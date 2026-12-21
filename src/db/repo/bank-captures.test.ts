/**
 * @jest-environment node
 */
import { eq } from 'drizzle-orm';

import { createTestDb } from '../../test/db';
import { augustNoon as at } from '../../test/dates';
import { createAccount } from './accounts';
import { setBalanceToday } from './adjust';
import { createCategory } from './categories';
import { createRecord, createTransfer, deleteRecord } from './transactions';
import {
  bankHistoryCorpus,
  dismissCapture,
  forgetHandled,
  getCapture,
  markParsed,
  markSaved,
  markUnreadable,
  pendingCaptures,
  recordCaptures,
  reviewableCaptures,
  similarSource,
} from './bank-captures';
import { bankCaptures } from '../schema';

const incoming = (key: string, day = 1, over: Record<string, unknown> = {}) => ({
  captureKey: key,
  sender: 'CIB',
  body: `Purchase of EGP ${day}00.00`,
  postedAt: at(day),
  ...over,
});

const PARSED = {
  amountMinor: 45_000,
  currency: 'EGP',
  direction: 'out' as const,
  merchant: 'CARREFOUR',
  matchedAccountId: null,
  matchedCategoryId: null,
  isWithdrawal: false,
};

describe('recording what was captured', () => {
  it('stores them and hands back how many were new', () => {
    const { db } = createTestDb();
    expect(recordCaptures(db, [incoming('a'), incoming('b', 2)])).toBe(2);
    expect(pendingCaptures(db)).toHaveLength(2);
  });

  /**
   * A messaging app re-posts a whole conversation when the next message lands,
   * so the same text arrives again AFTER the native store was drained and
   * cleared. Without the unique key it would be offered a second time.
   */
  it('ignores a message it has already seen', () => {
    const { db } = createTestDb();
    recordCaptures(db, [incoming('a')]);

    expect(recordCaptures(db, [incoming('a')])).toBe(0);
    expect(pendingCaptures(db)).toHaveLength(1);
  });

  describe('two payments worded exactly alike', () => {
    const noon = at(1).getTime();
    const HOUR = 3_600_000;

    it('offers both when they arrived at different times, handled or not', () => {
      const { db } = createTestDb();
      recordCaptures(db, [incoming('a', 1, { messageAt: noon })]);
      dismissCapture(db, pendingCaptures(db)[0].id);

      const second = incoming('a', 1, { messageAt: noon + HOUR });
      expect(recordCaptures(db, [second])).toBe(1);
      expect(pendingCaptures(db)).toHaveLength(1);
    });

    it('offers both when they arrive in one batch', () => {
      const { db } = createTestDb();
      const pair = [noon, noon + HOUR].map((messageAt) => incoming('a', 1, { messageAt }));
      expect(recordCaptures(db, pair)).toBe(2);
    });

    it('ignores the same message posted again later', () => {
      const { db } = createTestDb();
      recordCaptures(db, [incoming('a', 1, { messageAt: noon })]);
      expect(recordCaptures(db, [incoming('a', 5, { messageAt: noon })])).toBe(0);
    });

    /** Rows from before 1.43.1 are keyed by words alone. */
    it('does not offer an old message again after the update, but does offer a new one', () => {
      const { db } = createTestDb();
      recordCaptures(db, [incoming('a')]);
      dismissCapture(db, pendingCaptures(db)[0].id);

      expect(recordCaptures(db, [incoming('a', 2, { messageAt: noon - 2_000 })])).toBe(0);
      expect(recordCaptures(db, [incoming('a', 2, { messageAt: noon + HOUR })])).toBe(1);
    });

    it('goes by the words when a message comes without a time', () => {
      const { db } = createTestDb();
      recordCaptures(db, [incoming('a', 1, { messageAt: noon })]);
      expect(recordCaptures(db, [incoming('a', 2)])).toBe(0);
    });
  });

  /**
   * The native drain is DESTRUCTIVE — read and clear in one step — so one
   * repeat in a batch must not throw away the rest of it.
   */
  it('keeps the new ones when a batch contains a repeat', () => {
    const { db } = createTestDb();
    recordCaptures(db, [incoming('a')]);

    expect(recordCaptures(db, [incoming('a'), incoming('b', 2), incoming('c', 3)])).toBe(2);
    expect(pendingCaptures(db)).toHaveLength(3);
  });

  it('does nothing at all for an empty drain', () => {
    const { db } = createTestDb();
    expect(recordCaptures(db, [])).toBe(0);
  });

  it('reads the oldest first, because they are read in order', () => {
    const { db } = createTestDb();
    recordCaptures(db, [incoming('new', 9), incoming('old', 2)]);
    expect(pendingCaptures(db).map((c) => c.captureKey)).toEqual(['old', 'new']);
  });
});

describe('what the model made of a message', () => {
  const seed = () => {
    const { db } = createTestDb();
    recordCaptures(db, [incoming('a')]);
    return { db, id: pendingCaptures(db)[0].id };
  };

  it('stores the fields and stops it being pending', () => {
    const { db, id } = seed();
    markParsed(db, id, PARSED);

    const row = getCapture(db, id)!;
    expect(row.status).toBe('parsed');
    expect(row.amountMinor).toBe(45_000);
    expect(row.direction).toBe('out');
    expect(pendingCaptures(db)).toEqual([]);
  });

  /**
   * A screen that can only say "could not read this" leaves the user with
   * nothing to do. "That key was refused" names the fix.
   */
  it('keeps the reason it could not be read', () => {
    const { db, id } = seed();
    markUnreadable(db, id, 'That Gemini API key was refused.');

    const row = getCapture(db, id)!;
    expect(row.status).toBe('unreadable');
    expect(row.error).toMatch(/refused/);
  });

  it('clears a previous error when a retry succeeds', () => {
    const { db, id } = seed();
    markUnreadable(db, id, 'Could not reach Gemini.');
    markParsed(db, id, PARSED);

    // A stale error beside a good reading would be read as a warning about it.
    expect(getCapture(db, id)!.error).toBeNull();
  });
});

/**
 * The queue is what the user acts on. A message the model could not read stays
 * in it deliberately — it is still a bank alert the user may want to enter by
 * hand, and hiding it would mean the app quietly swallowed one.
 */
describe('the review queue', () => {
  const seed = () => {
    const { db } = createTestDb();
    createAccount(db, { id: 'bank', name: 'Bank', currency: 'EGP' });
    recordCaptures(db, [incoming('a', 1), incoming('b', 2), incoming('c', 3)]);
    const [first, second, third] = pendingCaptures(db);
    return { db, first, second, third };
  };

  /**
   * ALL THREE STATES, including `pending`.
   *
   * The row appears the moment the message lands rather than after the network
   * round trip that reads it — waiting several seconds for a row to exist makes
   * the app look like it missed the notification entirely.
   */
  it('holds everything captured and not yet acted on', () => {
    const { db, first, second } = seed();
    markParsed(db, first.id, PARSED);
    markUnreadable(db, second.id, 'Could not reach Gemini.');
    // The third is still pending, and is shown too — with a reading indicator.

    expect(reviewableCaptures(db).map((c) => c.captureKey).sort()).toEqual(['a', 'b', 'c']);
  });

  it('drops one the user dismissed', () => {
    const { db, first } = seed();
    markParsed(db, first.id, PARSED);
    dismissCapture(db, first.id);

    expect(reviewableCaptures(db).map((c) => c.captureKey)).not.toContain('a');
    // Kept rather than deleted, so it is never offered again.
    expect(getCapture(db, first.id)!.status).toBe('dismissed');
  });

  it('drops one a record was saved from, and links the two', () => {
    const { db, first } = seed();
    const record = createRecord(db, {
      type: 'expense',
      accountId: 'bank',
      amountMinor: 45_000,
      occurredAt: at(1),
    });
    markParsed(db, first.id, PARSED);
    markSaved(db, first.id, record.id);

    expect(reviewableCaptures(db).map((c) => c.captureKey)).not.toContain('a');
    expect(getCapture(db, first.id)!.transactionId).toBe(record.id);
  });

  it('shows the newest first', () => {
    const { db, first, second, third } = seed();
    for (const c of [first, second, third]) markParsed(db, c.id, PARSED);
    expect(reviewableCaptures(db).map((c) => c.captureKey)).toEqual(['c', 'b', 'a']);
  });
});

/**
 * These bodies are bank alerts — the most sensitive text this app holds — and
 * keeping them forever to no purpose is not what a local-first app should do.
 */
describe('forgetting what has been dealt with', () => {
  it('forgets old handled messages', () => {
    const { db } = createTestDb();
    recordCaptures(db, [incoming('old', 1)]);
    const [row] = pendingCaptures(db);
    dismissCapture(db, row.id);

    expect(forgetHandled(db, new Date(2026, 8, 20), 30)).toBe(1);
    expect(getCapture(db, row.id)).toBeUndefined();
  });

  /**
   * NEVER touches one still awaiting a decision, however old. A message that
   * sat unread for two months is exactly the one the user has not dealt with.
   */
  it('never forgets one still waiting on the user', () => {
    const { db } = createTestDb();
    recordCaptures(db, [incoming('pending', 1), incoming('parsed', 1)]);
    const [a, b] = pendingCaptures(db);
    markParsed(db, b.id, PARSED);

    expect(forgetHandled(db, new Date(2027, 0, 1), 30)).toBe(0);
    expect(getCapture(db, a.id)).toBeDefined();
    expect(getCapture(db, b.id)).toBeDefined();
  });

  it('keeps a handled message that is still recent', () => {
    const { db } = createTestDb();
    recordCaptures(db, [incoming('recent', 20)]);
    const [row] = pendingCaptures(db);
    dismissCapture(db, row.id);

    expect(forgetHandled(db, new Date(2026, 7, 25), 30)).toBe(0);
    expect(getCapture(db, row.id)).toBeDefined();
  });
});

/** Setup promises the message is deleted when it is dealt with. */
describe('the words of a message that has been dealt with', () => {
  const words = (db: ReturnType<typeof createTestDb>['db'], id: string) => {
    const row = getCapture(db, id)!;
    return [row.sender, row.body, row.merchant, row.amountMinor, row.error];
  };
  const GONE = ['', '', null, null, null];

  it('go when it is dismissed, and it is still not offered again', () => {
    const { db } = createTestDb();
    recordCaptures(db, [incoming('a', 1)]);
    const [row] = pendingCaptures(db);
    markParsed(db, row.id, PARSED);
    dismissCapture(db, row.id);

    expect(words(db, row.id)).toEqual(GONE);
    expect(recordCaptures(db, [incoming('a', 1)])).toBe(0);
  });

  it('go when it is saved', () => {
    const { db } = createTestDb();
    createAccount(db, { id: 'bank', name: 'Bank', currency: 'EGP' });
    const record = createRecord(db, { type: 'expense', accountId: 'bank', amountMinor: 100 });
    recordCaptures(db, [incoming('a', 1)]);
    const [row] = pendingCaptures(db);
    markParsed(db, row.id, PARSED);
    markSaved(db, row.id, record.id);

    expect(words(db, row.id)).toEqual(GONE);
  });

  it('go at launch when an older version left them behind', () => {
    const { db } = createTestDb();
    recordCaptures(db, [incoming('old', 20), incoming('waiting', 20)]);
    const [old, waiting] = pendingCaptures(db);
    db.update(bankCaptures).set({ status: 'dismissed' }).where(eq(bankCaptures.id, old.id)).run();

    forgetHandled(db, new Date(2026, 7, 25), 30);

    expect(words(db, old.id)).toEqual(GONE);
    expect(getCapture(db, waiting.id)!.body).not.toBe('');
  });
});

/**
 * THE LEDGER'S MEMORY of bank messages: what `lib/bank-history.ts` searches.
 * Every note here is invented.
 */
describe('the past records a new message is compared with', () => {
  const ledger = () => {
    const { db } = createTestDb();
    createAccount(db, { id: 'bank', name: 'Bank', currency: 'EGP' });
    createAccount(db, { id: 'cash', name: 'Cash', currency: 'EGP' });
    createCategory(db, { id: 'coffee', name: 'Coffee', kind: 'expense' });
    createCategory(db, { id: 'salary', name: 'Salary', kind: 'income' });
    return db;
  };

  it('hands back each note with how it is filed now', () => {
    const db = ledger();
    createRecord(db, {
      type: 'expense',
      accountId: 'bank',
      categoryId: 'coffee',
      amountMinor: 8_500,
      note: 'CREME\n\nPurchase at CREME',
      occurredAt: at(3),
    });
    createRecord(db, {
      type: 'income',
      accountId: 'bank',
      categoryId: 'salary',
      amountMinor: 900_000,
      note: 'Salary credited',
      occurredAt: at(4),
    });

    expect(bankHistoryCorpus(db, at(20))).toEqual([
      expect.objectContaining({ note: 'Salary credited', kind: 'income', category: 'Salary', account: 'Bank' }),
      expect.objectContaining({
        note: 'CREME\n\nPurchase at CREME',
        kind: 'expense',
        category: 'Coffee',
        account: 'Bank',
        occurredAt: at(3).getTime(),
      }),
    ]);
  });

  /**
   * A REFUND IS POSITIVE AND STILL AN EXPENSE. Its side comes from
   * `ledgerSide`, never the sign, or the model would be told a returned
   * purchase was filed as income.
   */
  it('reads a refund as the expense it is', () => {
    const db = ledger();
    createRecord(db, {
      type: 'expense',
      isRefund: true,
      accountId: 'bank',
      categoryId: 'coffee',
      amountMinor: 8_500,
      note: 'Refund from CREME',
      occurredAt: at(3),
    });

    expect(bankHistoryCorpus(db, at(20))[0].kind).toBe('expense');
  });

  /**
   * Cash out of a machine is a transfer, and the leg the money LEFT is what a
   * bank message describes. The other leg carries the same note and would
   * only offer the model the same record twice.
   */
  it('keeps the outgoing leg of a transfer and not the incoming one', () => {
    const db = ledger();
    const { out } = createTransfer(db, {
      fromAccountId: 'bank',
      toAccountId: 'cash',
      amountMinor: 200_000,
      note: 'ATM withdrawal EGP 2000',
      occurredAt: at(5),
    });

    const corpus = bankHistoryCorpus(db, at(20));
    expect(corpus).toHaveLength(1);
    expect(corpus[0]).toMatchObject({ id: out.id, kind: 'transfer', category: null, account: 'Bank' });
  });

  it('leaves out records with no note, and corrections', () => {
    const db = ledger();
    createRecord(db, { type: 'expense', accountId: 'bank', amountMinor: 100, occurredAt: at(3) });
    createRecord(db, { type: 'expense', accountId: 'bank', amountMinor: 100, note: '   ', occurredAt: at(3) });
    setBalanceToday(db, 'bank', 5_000);

    expect(bankHistoryCorpus(db, new Date())).toEqual([]);
  });

  it('reaches back a year, newest first, and no further than its cap', () => {
    const db = ledger();
    const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12);
    createRecord(db, { type: 'expense', accountId: 'bank', amountMinor: 1, note: 'old', occurredAt: day(2025, 7, 1) });
    createRecord(db, { type: 'expense', accountId: 'bank', amountMinor: 1, note: 'a', occurredAt: day(2026, 7, 1) });
    createRecord(db, { type: 'expense', accountId: 'bank', amountMinor: 1, note: 'b', occurredAt: day(2026, 8, 1) });

    const now = day(2026, 8, 20);
    expect(bankHistoryCorpus(db, now).map((r) => r.note)).toEqual(['b', 'a']);
    expect(bankHistoryCorpus(db, now, 1).map((r) => r.note)).toEqual(['b']);
  });
});

describe('the earlier record a message was linked to', () => {
  it('is stored with how many were cited', () => {
    const { db } = createTestDb();
    createAccount(db, { id: 'bank', name: 'Bank', currency: 'EGP' });
    const earlier = createRecord(db, {
      type: 'expense',
      accountId: 'bank',
      amountMinor: 100,
      note: 'Mum\n\nInstant transfer',
      occurredAt: at(1),
    });
    recordCaptures(db, [incoming('a', 2)]);
    const [row] = pendingCaptures(db);
    markParsed(db, row.id, { ...PARSED, similarTransactionId: earlier.id, similarCount: 3 });

    expect(getCapture(db, row.id)).toMatchObject({ similarTransactionId: earlier.id, similarCount: 3 });
    expect(similarSource(db, earlier.id)).toEqual({ note: 'Mum\n\nInstant transfer', category: null });
  });

  /**
   * DELETING THE OLD RECORD MUST NOT BE REFUSED. drizzle-kit drops `ON DELETE`
   * from a column it adds, so the migration says SET NULL by hand — without it
   * the foreign key would block deleting any record a message had cited.
   */
  it('lets go when that record is deleted', () => {
    const { db } = createTestDb();
    createAccount(db, { id: 'bank', name: 'Bank', currency: 'EGP' });
    const earlier = createRecord(db, {
      type: 'expense',
      accountId: 'bank',
      amountMinor: 100,
      note: 'Mum',
      occurredAt: at(1),
    });
    recordCaptures(db, [incoming('a', 2)]);
    const [row] = pendingCaptures(db);
    markParsed(db, row.id, { ...PARSED, similarTransactionId: earlier.id, similarCount: 2 });

    deleteRecord(db, earlier.id);

    expect(getCapture(db, row.id)?.similarTransactionId).toBeNull();
  });
});
