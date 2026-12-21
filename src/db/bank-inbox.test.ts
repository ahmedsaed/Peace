/**
 * @jest-environment node
 *
 * The ORDER of reading a bank message, which is where losing one lives.
 *
 * Every piece is tested where it is defined — the filtering and validation in
 * `lib/bank-sms.ts`, the storage in `repo/bank-captures.ts`, the transport in
 * `lib/gemini.ts`. What this guards is the sequence, and specifically the rule
 * that a BUSY MODEL MUST NOT BURN THE MESSAGE.
 */

jest.mock('../../modules/notification-listener/src/NotificationListenerModule', () => ({
  __esModule: true,
  default: {
    isPermitted: jest.fn(() => true),
    openSettings: jest.fn(),
    isEnabled: jest.fn(() => true),
    setEnabled: jest.fn(),
    pendingCount: jest.fn(() => 0),
    drain: jest.fn(() => '[]'),
  },
}));
jest.mock('../lib/secrets', () => ({ getGeminiKey: jest.fn(async () => 'a-key') }));
/**
 * The real client opens expo-sqlite, which does not exist in Node. A GETTER
 * rather than a value: the module under test imports `db` once at load, and each
 * test needs its own in-memory database behind that same binding.
 */
jest.mock('./client', () => ({
  get db() {
    return (globalThis as unknown as { __testDb: unknown }).__testDb;
  },
  sqliteDb: {},
  DATABASE_NAME: 'peace.db',
}));
jest.mock('../lib/gemini', () => {
  const actual = jest.requireActual('../lib/gemini');
  return { ...actual, readBankMessage: jest.fn() };
});

/* eslint-disable import/first */
import NotificationListener from '../../modules/notification-listener/src/NotificationListenerModule';
import { buildBankPrompt } from '../lib/bank-sms';
import { GeminiError, readBankMessage } from '../lib/gemini';
import { getGeminiKey } from '../lib/secrets';
import { createTestDb } from '../test/db';
import { drainCaptures, readPending } from './bank-inbox';
import { createAccount } from './repo/accounts';
import { pendingCaptures, recordCaptures } from './repo/bank-captures';
import { createCategory } from './repo/categories';
import { createRecord } from './repo/transactions';
import { bankCaptures } from './schema';
/* eslint-enable import/first */

const mocked = {
  drain: NotificationListener.drain as jest.Mock,
  isEnabled: NotificationListener.isEnabled as jest.Mock,
  readBankMessage: readBankMessage as jest.Mock,
  getGeminiKey: getGeminiKey as jest.Mock,
};

/** The module holds one `db`; point it at a fresh in-memory one per test. */
let db: ReturnType<typeof createTestDb>['db'];
beforeEach(() => {
  jest.clearAllMocks();
  db = createTestDb().db;
  (globalThis as unknown as { __testDb: unknown }).__testDb = db;
  mocked.getGeminiKey.mockResolvedValue('a-key');
  mocked.isEnabled.mockReturnValue(true);
});

const capture = (sender: string, body: string, postedAt = 1_760_000_000_000) => ({
  sender,
  body,
  packageName: 'com.google.android.apps.messaging',
  postedAt,
});

const GOOD = { amount: 450, currency: 'EGP', direction: 'out', merchant: 'CARREFOUR' };

describe('draining what the service captured', () => {
  it('keeps only the senders on the list', () => {
    mocked.drain.mockReturnValue(
      JSON.stringify([capture('CIB', 'Purchase of EGP 450'), capture('Mum', 'call me')])
    );

    expect(drainCaptures(['CIB'])).toBe(1);
    expect(pendingCaptures(db).map((c) => c.sender)).toEqual(['CIB']);
  });

  /**
   * THE STORE IS EMPTIED EITHER WAY. It is bounded, so leaving unwanted messages
   * in it would let a chatty group chat push a bank's own message out before it
   * was ever read.
   */
  it('drains even when nothing matches', () => {
    mocked.drain.mockReturnValue(JSON.stringify([capture('Mum', 'call me')]));

    expect(drainCaptures(['CIB'])).toBe(0);
    expect(mocked.drain).toHaveBeenCalledTimes(1);
  });

  it('reads nothing at all when no sender is configured', () => {
    mocked.drain.mockReturnValue(JSON.stringify([capture('CIB', 'Purchase of EGP 450')]));

    expect(drainCaptures([])).toBe(0);
    // Still drained: an empty list means "read nothing", not "keep everything".
    expect(mocked.drain).toHaveBeenCalledTimes(1);
  });

  it('survives the native module being absent', () => {
    // An old build, or a JS bundle running against native code without it.
    mocked.drain.mockImplementation(() => {
      throw new Error('no such module');
    });
    expect(drainCaptures(['CIB'])).toBe(0);
  });
});

describe('reading what is waiting', () => {
  // A transient failure pauses 1.5s before its one retry. Under a fake clock
  // that pause is still scheduled and awaited, in order — `read` just runs the
  // clock forward instead of three tests spending 4.5s of wall time on it.
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['Date'] }));
  afterEach(() => jest.useRealTimers());

  const read = async (...args: Parameters<typeof readPending>) => {
    const pending = readPending(...args);
    await jest.runAllTimersAsync();
    return pending;
  };

  const queue = (...bodies: string[]) => {
    recordCaptures(
      db,
      bodies.map((body, i) => ({
        captureKey: `k${i}`,
        sender: 'CIB',
        body,
        postedAt: new Date(2026, 7, i + 1),
      }))
    );
  };

  it('stores what the model made of each message', async () => {
    queue('Purchase of EGP 450 at CARREFOUR');
    mocked.readBankMessage.mockResolvedValue(GOOD);

    expect(await read('EGP', 'gemini-flash-latest')).toEqual({
      read: 1,
      failed: 0,
      deferred: 0,
    });

    const [row] = db.select().from(bankCaptures).all();
    expect(row.status).toBe('parsed');
    expect(row.amountMinor).toBe(45_000);
    expect(row.direction).toBe('out');
  });

  /**
   * THE BUG THIS FILE EXISTS FOR.
   *
   * `gemini-flash-latest` answers 503 "high demand" often enough that it is the
   * common path, not an edge case — measured against the live API, one attempt
   * in two. Marking the message unreadable parks it in the queue with an error
   * beside it and NOTHING to retry it, so a message that would have read
   * perfectly a minute later has to be typed in by hand forever.
   */
  it('leaves a message pending when the model is merely busy', async () => {
    queue('Purchase of EGP 450');
    mocked.readBankMessage.mockRejectedValue(
      new GeminiError('Gemini is unavailable right now.', true)
    );

    const outcome = await read('EGP', 'gemini-flash-latest');

    expect(outcome).toEqual({ read: 0, failed: 0, deferred: 1 });
    // Still pending, so its row offers to read it again, with the reason kept.
    expect(pendingCaptures(db)[0].error).toMatch(/unavailable/);
    // But not by itself: the next catch-up leaves it alone.
    mocked.readBankMessage.mockClear();
    await read('EGP', 'gemini-flash-latest');
    expect(mocked.readBankMessage).not.toHaveBeenCalled();
  });

  /**
   * A message put back after a failure must not look like one being read.
   *
   * Both are `pending`, so the screen can only tell them apart by being told
   * which one is in flight — and told when it stops, on EVERY way it can stop.
   * Missing the clear on a timeout is exactly the bug: a spinner on a message
   * that nothing will touch until the app is next opened.
   */
  it('says which message is being read, and clears it however the read ends', async () => {
    queue('Purchase of EGP 450 at CARREFOUR', 'Purchase of EGP 90 at CREME');
    const [first, second] = pendingCaptures(db);
    const seen: (string | null)[] = [];
    mocked.readBankMessage
      .mockResolvedValueOnce(GOOD)
      .mockRejectedValue(new GeminiError('Gemini did not answer in time.', true));

    await read('EGP', 'gemini-flash-latest', '', undefined, {
      onReading: (id) => seen.push(id),
    });

    expect(seen).toEqual([first.id, null, second.id, null]);
    // The second is waiting again, and nothing claims to be reading it.
    expect(pendingCaptures(db).map((c) => c.id)).toEqual([second.id]);
  });

  /** One retry turns most 503s into a reading nobody knew was at risk. */
  it('retries once, and keeps the reading when the second attempt lands', async () => {
    queue('Purchase of EGP 450');
    mocked.readBankMessage
      .mockRejectedValueOnce(new GeminiError('Gemini is unavailable right now.', true))
      .mockResolvedValueOnce(GOOD);

    expect(await read('EGP', 'gemini-flash-latest')).toEqual({
      read: 1,
      failed: 0,
      deferred: 0,
    });
    expect(mocked.readBankMessage).toHaveBeenCalledTimes(2);
  });

  /**
   * A wrong key is not going to become a right one. Retrying it wastes a call
   * and delays telling the user the one thing they can act on.
   */
  it('does not retry a failure a retry cannot fix', async () => {
    queue('Purchase of EGP 450');
    mocked.readBankMessage.mockRejectedValue(
      new GeminiError('That Gemini API key was refused.', false)
    );

    const outcome = await read('EGP', 'gemini-flash-latest');

    expect(outcome).toEqual({ read: 0, failed: 1, deferred: 0 });
    expect(mocked.readBankMessage).toHaveBeenCalledTimes(1);
    expect(pendingCaptures(db)).toHaveLength(0);

    const [row] = db.select().from(bankCaptures).all();
    expect(row.status).toBe('unreadable');
    // The reason is kept, so the screen names the fix rather than shrugging.
    expect(row.error).toMatch(/key was refused/);
  });

  /** One bad message must not stop the rest of the queue. */
  it('carries on past a message it cannot read', async () => {
    queue('first', 'second');
    mocked.readBankMessage
      .mockRejectedValueOnce(new GeminiError('That Gemini API key was refused.', false))
      .mockResolvedValueOnce(GOOD);

    expect(await read('EGP', 'gemini-flash-latest')).toEqual({
      read: 1,
      failed: 1,
      deferred: 0,
    });
  });

  /**
   * Messages stay pending and are read the moment a key is added. Marking them
   * unreadable here would bury a queue of perfectly good messages behind a
   * setting, and the user would have to enter every one by hand.
   */
  it('does nothing at all without a key, and marks nothing', async () => {
    queue('Purchase of EGP 450');
    mocked.getGeminiKey.mockResolvedValue(null);

    expect(await read('EGP', 'gemini-flash-latest')).toEqual({
      read: 0,
      failed: 0,
      deferred: 0,
    });
    expect(mocked.readBankMessage).not.toHaveBeenCalled();
    expect(pendingCaptures(db)).toHaveLength(1);
  });

  it('asks for nothing when the queue is empty', async () => {
    expect(await read('EGP', 'gemini-flash-latest')).toEqual({
      read: 0,
      failed: 0,
      deferred: 0,
    });
    expect(mocked.getGeminiKey).not.toHaveBeenCalled();
  });

  /**
   * REPORTED AFTER EACH MESSAGE, not once at the end.
   *
   * Every message is its own network round trip, so a queue of three finished
   * its first several seconds before its last — and reporting only at the end
   * meant the app sat on answers it already had while the screen showed
   * nothing. Counted rather than merely called: one notification at the end
   * would satisfy "was it called".
   */
  it('reports progress per message, not once at the end', async () => {
    queue('first', 'second', 'third');
    mocked.readBankMessage.mockResolvedValue(GOOD);

    const seen: number[] = [];
    await read('EGP', 'gemini-flash-latest', '', () => seen.push(1));

    expect(seen).toHaveLength(3);
  });

  /** A message that could not be read is news too — the row has to stop spinning. */
  it('reports a failure as progress as well', async () => {
    queue('first');
    mocked.readBankMessage.mockRejectedValue(
      new GeminiError('That Gemini API key was refused.', false)
    );

    let calls = 0;
    await read('EGP', 'gemini-flash-latest', '', () => {
      calls += 1;
    });

    expect(calls).toBe(1);
  });

  /**
   * A DEFERRED MESSAGE IS NOT PROGRESS. It stays pending and its row keeps
   * spinning, which is the truth — announcing it would repaint the screen to
   * say nothing changed.
   */
  it('says nothing when a message is merely deferred', async () => {
    queue('first');
    mocked.readBankMessage.mockRejectedValue(new GeminiError('Gemini is busy.', true));

    let calls = 0;
    await read('EGP', 'gemini-flash-latest', '', () => {
      calls += 1;
    });

    expect(calls).toBe(0);
  });

  it('reads the oldest first, because that is the order the money moved', async () => {
    queue('oldest', 'newest');
    mocked.readBankMessage.mockResolvedValue(GOOD);

    await read('EGP', 'gemini-flash-latest');

    const prompts = mocked.readBankMessage.mock.calls.map((call) => call[2] as string);
    expect(prompts[0]).toContain('oldest');
    expect(prompts[1]).toContain('newest');
  });
});

/**
 * LEARNING FROM PAST RECORDS. A flow cannot show this — it needs a Gemini key —
 * so the prompt the model would be sent is asserted here instead. Every name,
 * number and message is invented.
 */
describe('past records in the reading', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['Date'] }));
  afterEach(() => jest.useRealTimers());

  const read = async (...args: Parameters<typeof readPending>) => {
    const pending = readPending(...args);
    await jest.runAllTimersAsync();
    return pending;
  };

  const MESSAGE = 'Instant transfer of EGP 300 from xxx4410 to AHMED M*** S*** A****. Ref 556677';
  const NOW = new Date(2026, 7, 20, 12);

  /** Two earlier transfers to the same person, and one typed in later. */
  const ledger = () => {
    createAccount(db, { id: 'bank', name: 'Bank', currency: 'EGP' });
    createCategory(db, { id: 'family', name: 'Family', kind: 'expense' });
    const older = createRecord(db, {
      type: 'expense',
      accountId: 'bank',
      categoryId: 'family',
      amountMinor: 50_000,
      note: 'Mum\n\nInstant transfer of EGP 500 from xxx4410 to AHMED M*** S*** A****. Ref 112233',
      occurredAt: new Date(2026, 6, 1, 12),
    });
    const newer = createRecord(db, {
      type: 'expense',
      accountId: 'bank',
      categoryId: 'family',
      amountMinor: 70_000,
      note: 'Mum\n\nInstant transfer of EGP 700 from xxx4410 to AHMED M*** S*** A****. Ref 445566',
      occurredAt: new Date(2026, 7, 1, 12),
    });
    // Typed in by hand AFTER the message arrived: it must not steer the reading.
    createRecord(db, {
      type: 'expense',
      accountId: 'bank',
      amountMinor: 30_000,
      note: 'Typed later: transfer to AHMED M*** S*** A****',
      occurredAt: new Date(2026, 7, 15, 12),
    });
    recordCaptures(db, [
      { captureKey: 'k', sender: 'CIB', body: MESSAGE, postedAt: new Date(2026, 7, 10, 12) },
    ]);
    return { older, newer };
  };

  const sentPrompt = () => mocked.readBankMessage.mock.calls[0][2] as string;

  it('shows the model the earlier look-alikes, numbers masked', async () => {
    ledger();
    mocked.readBankMessage.mockResolvedValue({ ...GOOD, similar_to: [] });

    await read('EGP', 'gemini-flash-latest', '', undefined, { now: NOW });

    const prompt = sentPrompt();
    expect(prompt).toContain('Past records:');
    expect(prompt).toMatch(/\[1\] filed as expense › Family, account Bank: Mum ⏎/);
    expect(prompt).toContain('[2] filed as expense › Family');
    // Only the past: the record typed after the message arrived is not offered.
    expect(prompt).not.toContain('Typed later');
    // Another transaction's amount and reference stay on the phone; the account
    // tail the new message also carries is sent either way.
    expect(prompt).not.toMatch(/112233|445566|EGP 500|EGP 700/);
    expect(prompt).toContain('xxx4410');
    // And the schema asks for the citation.
    expect(mocked.readBankMessage.mock.calls[0][3].properties).toHaveProperty('similar_to');
  });

  /** OFF MEANS NOTHING EARLIER LEAVES THE PHONE, and the prompt is as it always was. */
  it('sends nothing earlier when the setting is off', async () => {
    ledger();
    mocked.readBankMessage.mockResolvedValue(GOOD);

    await read('EGP', 'gemini-flash-latest', '', undefined, { learnFromHistory: false, now: NOW });

    const prompt = sentPrompt();
    expect(prompt).not.toContain('Past records');
    expect(prompt).not.toContain('Mum');
    expect(prompt).toBe(buildBankPrompt(MESSAGE, ['Bank'], '', ['Family']));
  });

  it('links the message to the newest of two or more cited records', async () => {
    const { newer } = ledger();
    mocked.readBankMessage.mockResolvedValue({ ...GOOD, similar_to: [1, 2] });

    await read('EGP', 'gemini-flash-latest', '', undefined, { now: NOW });

    const [row] = db.select().from(bankCaptures).all();
    expect(row.similarTransactionId).toBe(newer.id);
    expect(row.similarCount).toBe(2);
  });

  /** One earlier payment is not a habit. */
  it('links nothing when only one was cited', async () => {
    ledger();
    mocked.readBankMessage.mockResolvedValue({ ...GOOD, similar_to: [1] });

    await read('EGP', 'gemini-flash-latest', '', undefined, { now: NOW });

    const [row] = db.select().from(bankCaptures).all();
    expect(row.status).toBe('parsed');
    expect(row.similarTransactionId).toBeNull();
    expect(row.similarCount).toBeNull();
  });

  it('links nothing when the model cites records it was never shown', async () => {
    ledger();
    mocked.readBankMessage.mockResolvedValue({ ...GOOD, similar_to: [7, 9] });

    await read('EGP', 'gemini-flash-latest', '', undefined, { now: NOW });

    expect(db.select().from(bankCaptures).all()[0].similarTransactionId).toBeNull();
  });

  it('sends no past records section on an empty ledger', async () => {
    createAccount(db, { id: 'bank', name: 'Bank', currency: 'EGP' });
    recordCaptures(db, [{ captureKey: 'k', sender: 'CIB', body: MESSAGE, postedAt: NOW }]);
    mocked.readBankMessage.mockResolvedValue(GOOD);

    await read('EGP', 'gemini-flash-latest', '', undefined, { now: NOW });

    expect(sentPrompt()).toBe(buildBankPrompt(MESSAGE, ['Bank'], '', []));
  });
});
