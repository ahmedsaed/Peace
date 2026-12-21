/**
 * Captured bank messages.
 *
 * Pure database, tested against real SQLite in Node. The native capture lives in
 * `modules/notification-listener`, the reading in `lib/bank-sms.ts`, and the
 * orchestration in `db/bank-inbox.ts` — this file only stores and retrieves.
 */

import { and, desc, eq, gte, inArray, isNull, like, ne, sql } from 'drizzle-orm';
import { type BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';

import type { PastRecord } from '../../lib/bank-history';
import { newId } from '../../lib/id';
import * as schema from '../schema';
import { accounts, bankCaptures, categories, transactions } from '../schema';
import { ledgerSide } from './predicates';

type Db = BaseSQLiteDatabase<'sync', unknown, typeof schema>;

export type IncomingCapture = {
  /** Sender and words, hashed (`captureKey` in `lib/bank-sms.ts`). */
  captureKey: string;
  sender: string;
  body: string;
  postedAt: Date;
  /** The message's own time, when the messaging app gives one. */
  messageAt?: number;
};

/** The words, then the time: the same payment twice is two messages. */
const storedKey = ({ captureKey, messageAt }: IncomingCapture) =>
  messageAt ? `${captureKey}-${messageAt}` : captureKey;

/** How far a messaging app's clock may run ahead of the notification's. */
const CLOCK_SLACK_MS = 60_000;

/**
 * Is this a message we already have, stored under the other kind of key?
 *
 * WITH a time, against a row that has none: rows from before 1.43.1 are keyed by
 * words alone, and an update must not offer those again. Such a row was posted
 * when its message arrived, so anything dated later is a new one.
 *
 * WITHOUT a time there are only the words to go by, so any row with the same
 * ones counts.
 */
function knownByWords(db: Db, capture: IncomingCapture): boolean {
  const { captureKey: words, messageAt } = capture;
  const match = messageAt
    ? and(
        eq(bankCaptures.captureKey, words),
        gte(bankCaptures.postedAt, new Date(messageAt - CLOCK_SLACK_MS))
      )
    : like(bankCaptures.captureKey, `${words}-%`);
  return db.select({ id: bankCaptures.id }).from(bankCaptures).where(match).get() !== undefined;
}

/**
 * Record messages that have just been drained off the native store.
 *
 * ONE STATEMENT, and it ignores anything already known. The native drain is
 * destructive — the store is read and cleared together — so this runs at the
 * one moment where losing a row loses the message for good. Doing it as an
 * insert that silently skips duplicates means a message re-posted by the
 * messaging app costs nothing, and a partly-failed batch cannot lose the rest.
 *
 * Returns how many were genuinely new, so the caller can say so without
 * counting the ones it skipped.
 */
export function recordCaptures(db: Db, incoming: IncomingCapture[]): number {
  const fresh = incoming.filter((capture) => !knownByWords(db, capture));
  if (fresh.length === 0) return 0;

  const before = countCaptures(db);

  db.insert(bankCaptures)
    .values(
      fresh.map((capture) => ({
        id: newId(),
        captureKey: storedKey(capture),
        sender: capture.sender,
        body: capture.body,
        postedAt: capture.postedAt,
      }))
    )
    // The unique index on `capture_key` is what makes this safe; without the
    // conflict clause the whole batch would throw on one repeat.
    .onConflictDoNothing({ target: bankCaptures.captureKey })
    .run();

  return countCaptures(db) - before;
}

function countCaptures(db: Db): number {
  return db.select({ n: sql<number>`count(*)` }).from(bankCaptures).get()?.n ?? 0;
}

/** Messages waiting to be read, oldest first — they are read in order. */
export function pendingCaptures(db: Db, limit = 25): schema.BankCapture[] {
  return db
    .select()
    .from(bankCaptures)
    .where(eq(bankCaptures.status, 'pending'))
    .orderBy(bankCaptures.postedAt)
    .limit(limit)
    .all();
}

/**
 * Messages nothing has tried to read yet, oldest first.
 *
 * A `pending` row with an `error` WAS tried and put back (see `markDeferred`).
 * It is left out so that a new message arriving does not re-send every old one
 * that failed: a message is read once by itself, and after that when asked.
 */
export function untriedCaptures(db: Db, limit = 25): schema.BankCapture[] {
  return db
    .select()
    .from(bankCaptures)
    .where(and(eq(bankCaptures.status, 'pending'), isNull(bankCaptures.error)))
    .orderBy(bankCaptures.postedAt)
    .limit(limit)
    .all();
}

export type ParsedFields = {
  amountMinor: number | null;
  currency: string | null;
  direction: 'out' | 'in' | null;
  merchant: string | null;
  /** Resolved to a real account when the model named one this ledger has. */
  matchedAccountId: string | null;
  /** Likewise for the category, matched within the right side of the ledger. */
  matchedCategoryId: string | null;
  /** Cash out of a machine: a transfer, never spending. */
  isWithdrawal: boolean;
  /**
   * The most recent earlier record the model said is the same counterparty, and
   * how many it cited. Both null unless it cited at least two.
   */
  similarTransactionId?: string | null;
  similarCount?: number | null;
};

/** What the model made of a message. */
export function markParsed(db: Db, id: string, fields: ParsedFields): void {
  db.update(bankCaptures)
    .set({ ...fields, status: 'parsed', error: null })
    .where(eq(bankCaptures.id, id))
    .run();
}

/**
 * It could not be read, and why.
 *
 * The reason is stored rather than discarded: a screen that can only say
 * "could not read this" leaves the user with nothing to do, where "that key was
 * refused" names the fix. Same rule as everywhere else network failures reach a
 * person.
 */
export function markUnreadable(db: Db, id: string, error: string): void {
  db.update(bankCaptures)
    .set({ status: 'unreadable', error })
    .where(eq(bankCaptures.id, id))
    .run();
}

/**
 * Tried, and put back: a busy model or no signal, which another go may fix.
 *
 * Still `pending`, unlike `markUnreadable`, so the row offers to read it again.
 * The reason is what tells it apart from a message nobody has tried, and it is
 * stored so that a restart does not forget the attempt.
 */
export function markDeferred(db: Db, id: string, error: string): void {
  db.update(bankCaptures).set({ error }).where(eq(bankCaptures.id, id)).run();
}

/**
 * What is wiped the moment a message is dealt with: everything it SAID.
 *
 * Setup promises the message is deleted once it is approved or dismissed. The
 * row itself stays a month (`forgetHandled`), because its key is what stops a
 * messaging app that re-posts the conversation from offering it again — and a
 * key is all that needs.
 */
const FORGOTTEN = {
  sender: '',
  body: '',
  error: null,
  amountMinor: null,
  currency: null,
  direction: null,
  merchant: null,
} as const;

/** The user said no. The row is kept, emptied, so it is not offered again. */
export function dismissCapture(db: Db, id: string): void {
  db.update(bankCaptures).set({ ...FORGOTTEN, status: 'dismissed' }).where(eq(bankCaptures.id, id)).run();
}

/**
 * A record was saved from this message.
 *
 * Told AFTER the write, never before — the same rule a recurring rule follows.
 * Marking it first and then failing to save loses the message; not marking it
 * offers the same transaction again tomorrow.
 */
export function markSaved(db: Db, id: string, transactionId: string): void {
  db.update(bankCaptures)
    .set({ ...FORGOTTEN, status: 'saved', transactionId })
    .where(eq(bankCaptures.id, id))
    .run();
}

/**
 * Everything the user can see: captured, and not yet acted on.
 *
 * ALL THREE STATES, and each for its own reason.
 *
 * `pending` appears the moment the message lands, before anything has been read
 * — waiting several seconds for a network round trip before the row exists
 * makes the app look like it missed the notification, which is the impression
 * this feature can least afford.
 *
 * `unreadable` stays because a message the model could not make sense of is
 * still a bank alert the user may want to enter by hand; hiding it would mean
 * the app quietly swallowed one.
 */
export function reviewableCaptures(db: Db, limit = 100): schema.BankCapture[] {
  return db
    .select()
    .from(bankCaptures)
    .where(
      and(
        inArray(bankCaptures.status, ['pending', 'parsed', 'unreadable']),
        isNull(bankCaptures.transactionId)
      )
    )
    .orderBy(desc(bankCaptures.postedAt))
    .limit(limit)
    .all();
}

export function getCapture(db: Db, id: string): schema.BankCapture | undefined {
  return db.select().from(bankCaptures).where(eq(bankCaptures.id, id)).get();
}

/**
 * Drop the emptied rows of messages dealt with long enough ago that no
 * messaging app will post them again. Nothing still awaiting a decision is ever
 * touched, however old.
 *
 * Also empties any handled row that still has its text: versions before 1.42.1
 * kept it for the month, and a backup made by one brings it back.
 */
export function forgetHandled(db: Db, now: Date, days = 30): number {
  db.update(bankCaptures)
    .set(FORGOTTEN)
    .where(and(inArray(bankCaptures.status, ['saved', 'dismissed']), ne(bankCaptures.body, '')))
    .run();

  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const doomed = db
    .select({ id: bankCaptures.id })
    .from(bankCaptures)
    .where(and(inArray(bankCaptures.status, ['saved', 'dismissed']), sql`${bankCaptures.postedAt} < ${cutoff.getTime()}`))
    .all();

  if (doomed.length === 0) return 0;
  db.delete(bankCaptures)
    .where(inArray(bankCaptures.id, doomed.map((row) => row.id)))
    .run();
  return doomed.length;
}

/**
 * The ledger's memory of bank messages: recent records with a note, and how
 * each is filed NOW.
 *
 * The notes are the memory because captures are forgotten after a month
 * (`forgetHandled`) while a saved record keeps the message in its note. The
 * CURRENT category and account are the truth, because they already carry every
 * correction made since the record was saved.
 *
 * THE INCOMING LEG OF A TRANSFER IS LEFT OUT and the outgoing one kept: both
 * carry the same note, and the leg the money left from is the one a bank
 * message describes — cash out of a machine is a transfer to Cash, and exactly
 * the history the next withdrawal wants. Corrections are left out too; nobody
 * files a bank message as one.
 *
 * Bounded twice — a year back, and the most recent `limit` of those — because
 * the whole corpus is indexed in memory on every catch-up.
 */
export function bankHistoryCorpus(db: Db, now: Date, limit = 2000): PastRecord[] {
  const since = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
  const rows = db
    .select({
      id: transactions.id,
      note: transactions.note,
      occurredAt: transactions.occurredAt,
      amountMinor: transactions.amountMinor,
      transferPairId: transactions.transferPairId,
      isAdjustment: transactions.isAdjustment,
      isRefund: transactions.isRefund,
      category: categories.name,
      account: accounts.name,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(
      and(
        gte(transactions.occurredAt, since),
        sql`trim(coalesce(${transactions.note}, '')) <> ''`,
        eq(transactions.isAdjustment, false),
        // A transfer is two rows; keep the leg the money LEFT.
        sql`(${transactions.transferPairId} is null or ${transactions.amountMinor} < 0)`
      )
    )
    .orderBy(desc(transactions.occurredAt))
    .limit(limit)
    .all();

  return rows.map((row) => ({
    id: row.id,
    note: row.note ?? '',
    occurredAt: row.occurredAt.getTime(),
    kind: ledgerSide(row),
    category: row.category,
    account: row.account,
  }));
}

/** The note and category name of the record a capture was linked to. */
export function similarSource(
  db: Db,
  transactionId: string
): { note: string | null; category: string | null } | undefined {
  return db
    .select({ note: transactions.note, category: categories.name })
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(eq(transactions.id, transactionId))
    .get();
}
