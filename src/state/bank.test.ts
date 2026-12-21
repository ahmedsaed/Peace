/**
 * @jest-environment node
 *
 * What a pending bank message SHOWS while a queue is being read.
 *
 * Next in line and tried-and-put-back are the same `pending` row in SQLite, so
 * only the run itself can tell them apart. The real reader runs here, over a
 * fake model, because the order it announces things in is what is being tested.
 */

jest.mock('../../modules/notification-listener/src/NotificationListenerModule', () => ({
  __esModule: true,
  default: { isEnabled: jest.fn(() => true), drain: jest.fn(() => '[]') },
}));
jest.mock('../lib/secrets', () => ({ getGeminiKey: jest.fn(async () => 'a-key') }));
jest.mock('./settings', () => ({ useSetting: jest.fn() }));
jest.mock('./stalls', () => ({
  track: (_name: string, work: () => unknown) => work(),
  trackSync: (_name: string, work: () => unknown) => work(),
}));
jest.mock('../db/client', () => ({
  get db() {
    return (globalThis as unknown as { __testDb: unknown }).__testDb;
  },
}));
jest.mock('../lib/gemini', () => ({
  ...jest.requireActual('../lib/gemini'),
  readBankMessage: jest.fn(),
}));

/* eslint-disable import/first */
import { recordCaptures } from '../db/repo/bank-captures';
import { bankCaptures } from '../db/schema';
import { GeminiError, readBankMessage } from '../lib/gemini';
import { getGeminiKey } from '../lib/secrets';
import { createTestDb } from '../test/db';
import { pendingState, runBankCatchUp, useBankInbox } from './bank';
/* eslint-enable import/first */

const model = readBankMessage as jest.Mock;
const GOOD = { amount: 450, currency: 'EGP', direction: 'out', merchant: 'CARREFOUR' };
const BUSY = new GeminiError('Gemini is busy.', true);
const INPUT = { senders: ['CIB'], homeCurrency: 'EGP', geminiModel: 'm', aiEnabled: true };

let db: ReturnType<typeof createTestDb>['db'];
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['Date'] });
  model.mockReset();
  (getGeminiKey as jest.Mock).mockResolvedValue('a-key');
  db = createTestDb().db;
  (globalThis as unknown as { __testDb: unknown }).__testDb = db;
  useBankInbox.setState({ readingId: null, queuedIds: [] });
  recordCaptures(
    db,
    ['one', 'two', 'three'].map((body, i) => ({
      captureKey: body,
      sender: 'CIB',
      body,
      postedAt: new Date(2026, 7, i + 1),
    }))
  );
});
afterEach(() => jest.useRealTimers());

/** What each row shows, oldest message first. */
const rows = () =>
  db
    .select()
    .from(bankCaptures)
    .orderBy(bankCaptures.postedAt)
    .all()
    .map((capture) => pendingState(useBankInbox.getState(), capture));

const run = async () => {
  const done = runBankCatchUp(INPUT);
  await jest.runAllTimersAsync();
  await done;
};

it('spins on one message and queues the rest', async () => {
  const seen: unknown[] = [];
  model.mockImplementation(async () => {
    seen.push(rows());
    return GOOD;
  });

  await run();

  expect(seen).toEqual([
    ['reading', 'queued', 'queued'],
    [null, 'reading', 'queued'],
    [null, null, 'reading'],
  ]);
  expect(rows()).toEqual([null, null, null]);
});

it('offers a retry only on the message that was tried and put back', async () => {
  const seen: unknown[] = [];
  model.mockRejectedValueOnce(BUSY).mockRejectedValueOnce(BUSY).mockImplementation(async () => {
    seen.push(rows());
    return GOOD;
  });

  await run();

  expect(seen[0]).toEqual(['stalled', 'reading', 'queued']);
  expect(rows()).toEqual(['stalled', null, null]);
});

it('puts a message back in line when a retry is asked for during the run', async () => {
  const seen: unknown[] = [];
  model.mockRejectedValueOnce(BUSY).mockRejectedValueOnce(BUSY).mockImplementation(async () => {
    if (seen.length === 0) void runBankCatchUp(INPUT);
    seen.push(rows());
    return GOOD;
  });

  await run();

  expect(seen).toEqual([
    ['queued', 'reading', 'queued'],
    ['queued', null, 'reading'],
    ['reading', null, null],
  ]);
  expect(rows()).toEqual([null, null, null]);
});

/** An hourglass with nothing coming would never end. */
it('leaves nothing queued when there is no key to read with', async () => {
  (getGeminiKey as jest.Mock).mockResolvedValue(null);

  await run();

  expect(model).not.toHaveBeenCalled();
  expect(rows()).toEqual(['stalled', 'stalled', 'stalled']);
});
