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
jest.mock('./ai', () => ({ useAi: jest.fn() }));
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
import NotificationListener from '../../modules/notification-listener/src/NotificationListenerModule';
import { recordCaptures } from '../db/repo/bank-captures';
import { bankCaptures } from '../db/schema';
import { GeminiError, readBankMessage } from '../lib/gemini';
import { getGeminiKey } from '../lib/secrets';
import { createTestDb } from '../test/db';
import { pendingState, retryBankMessage, runBankCatchUp, useBankInbox } from './bank';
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

const idOf = (body: string) =>
  db.select().from(bankCaptures).all().find((capture) => capture.body === body)!.id;

/** Android hands over a new message at the next drain. */
const arrive = (body: string) =>
  (NotificationListener.drain as jest.Mock).mockReturnValueOnce(
    JSON.stringify([
      {
        sender: 'CIB',
        body,
        packageName: 'com.google.android.apps.messaging',
        postedAt: new Date(2026, 7, 20).getTime(),
      },
    ])
  );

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

/** A new message must not re-send the ones that already failed. */
it('lines up a message that arrives during a run, and only that one', async () => {
  const seen: unknown[] = [];
  model.mockRejectedValueOnce(BUSY).mockRejectedValueOnce(BUSY).mockImplementation(async () => {
    if (seen.length === 0) {
      arrive('four');
      void runBankCatchUp(INPUT);
    }
    seen.push(rows());
    return GOOD;
  });

  await run();

  expect(seen).toEqual([
    ['stalled', 'reading', 'queued', 'queued'],
    ['stalled', null, 'reading', 'queued'],
    ['stalled', null, null, 'reading'],
  ]);
  expect(rows()).toEqual(['stalled', null, null, null]);
});

it('reads only the new message when others failed earlier', async () => {
  model.mockRejectedValue(BUSY);
  await run();
  const seen: unknown[] = [];
  model.mockReset().mockImplementation(async () => {
    seen.push(rows());
    return GOOD;
  });

  arrive('four');
  await run();
  await run();

  expect(seen).toEqual([['stalled', 'stalled', 'stalled', 'reading']]);
});

/** Both asked for during one run: neither may swallow the other. */
it('keeps a tapped row in line when a new message arrives too', async () => {
  const seen: unknown[] = [];
  model.mockRejectedValueOnce(BUSY).mockRejectedValueOnce(BUSY).mockImplementation(async () => {
    if (seen.length === 0) {
      void retryBankMessage(INPUT, idOf('one'));
      arrive('four');
      void runBankCatchUp(INPUT);
    }
    seen.push(rows());
    return GOOD;
  });

  await run();

  expect(seen).toEqual([
    ['queued', 'reading', 'queued', 'queued'],
    ['queued', null, 'reading', 'queued'],
    ['queued', null, null, 'reading'],
    ['reading', null, null, null],
  ]);
  expect(rows()).toEqual([null, null, null, null]);
});

it('retries only the row that was tapped', async () => {
  model.mockRejectedValue(BUSY);
  await run();
  expect(rows()).toEqual(['stalled', 'stalled', 'stalled']);

  const seen: unknown[] = [];
  model.mockReset().mockImplementation(async () => {
    seen.push(rows());
    return GOOD;
  });
  const done = retryBankMessage(INPUT, idOf('two'));
  await jest.runAllTimersAsync();
  await done;

  expect(seen).toEqual([['stalled', 'reading', 'stalled']]);
  expect(rows()).toEqual(['stalled', null, 'stalled']);
});

it('puts a row tapped during a run at the end of it, and leaves the others alone', async () => {
  const seen: unknown[] = [];
  model
    .mockRejectedValueOnce(BUSY)
    .mockRejectedValueOnce(BUSY)
    .mockRejectedValueOnce(BUSY)
    .mockRejectedValueOnce(BUSY)
    .mockImplementation(async () => {
      // Twice: a second tap must not buy a second reading.
      if (seen.length === 0) {
        void retryBankMessage(INPUT, idOf('one'));
        void retryBankMessage(INPUT, idOf('one'));
      }
      seen.push(rows());
      return GOOD;
    });

  await run();

  expect(seen).toEqual([
    ['queued', 'stalled', 'reading'],
    ['reading', 'stalled', null],
  ]);
  expect(rows()).toEqual([null, 'stalled', null]);
});

/** An hourglass with nothing coming would never end. */
it('leaves nothing queued when there is no key to read with', async () => {
  (getGeminiKey as jest.Mock).mockResolvedValue(null);

  await run();

  expect(model).not.toHaveBeenCalled();
  expect(rows()).toEqual(['stalled', 'stalled', 'stalled']);
});

/** Android may stop the process as soon as a background reading resolves. */
it('settles only when a pass asked for during the run is done too', async () => {
  let second: Promise<void> | undefined;
  model.mockImplementation(async () => {
    if (!second) {
      arrive('four');
      second = runBankCatchUp(INPUT);
      void second.then(() => expect(rows()).toEqual([null, null, null, null]));
    }
    return GOOD;
  });

  await run();
  await second;

  expect(model).toHaveBeenCalledTimes(4);
});
