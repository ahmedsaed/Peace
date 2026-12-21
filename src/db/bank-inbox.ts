/**
 * From a notification on the lock screen to a record waiting to be approved.
 *
 * Composition only — every decision lives elsewhere and is tested there:
 * the native module captures, `lib/bank-sms.ts` filters and validates,
 * `lib/gemini.ts` talks to the model, `repo/bank-captures.ts` stores. This file
 * owns the ORDER, which is where the losing-a-message mistakes live.
 *
 * NOTHING HERE IS LOAD-BEARING. Every failure ends with the ledger untouched
 * and, at worst, a message still sitting in the queue to be read later. A dead
 * network, a missing key or a model having a bad day must never stop a record
 * being entered by hand.
 */

import NotificationListener from '../../modules/notification-listener/src/NotificationListenerModule';
import {
  BANK_RESPONSE_SCHEMA,
  buildBankPrompt,
  captureKey,
  matchAccount,
  matchesSender,
  parseBankReading,
  parseCaptures,
} from '../lib/bank-sms';
import {
  buildHistoryIndex,
  citedRecords,
  similarRecords,
  type HistoryIndex,
  type PastRecord,
} from '../lib/bank-history';
import { matchCategory } from '../lib/receipt';
import { trackSync } from '../state/stalls';
import { listAccountsWithBalance } from './repo/accounts';
import { listCategoriesFlat } from './repo/categories';
import { GeminiError, readBankMessage } from '../lib/gemini';
import { getGeminiKey } from '../lib/secrets';
import { db } from './client';
import {
  bankHistoryCorpus,
  markDeferred,
  markParsed,
  markUnreadable,
  pendingCaptures,
  recordCaptures,
  untriedCaptures,
} from './repo/bank-captures';

/** Whether the listener has been granted access on the system settings screen. */
export const isPermitted = () => NotificationListener.isPermitted();
export const openListenerSettings = () => NotificationListener.openSettings();
export const isCapturing = () => NotificationListener.isEnabled();
export const setCapturing = (on: boolean) => NotificationListener.setEnabled(on);

/**
 * Take everything the service captured and keep what a bank sent.
 *
 * THE SENDER FILTER IS APPLIED HERE, not natively, and the drain happens first
 * regardless. The native store must be emptied even of messages we do not want
 * — leaving them would fill a bounded store with a chatty friend's texts until
 * the bank's own message was pushed out of it.
 *
 * Returns how many NEW bank messages were kept, so a screen can say so without
 * counting the ones it threw away.
 */
export function drainCaptures(senders: string[]): number {
  let raw: string;
  try {
    raw = NotificationListener.drain();
  } catch (error) {
    // The module is missing entirely — an old build, or a JS bundle running
    // against native code that does not have it. Not a reason to fail a launch.
    console.warn('[bank] could not drain the capture store', error);
    return 0;
  }

  const wanted = parseCaptures(raw).filter((capture) => matchesSender(capture.sender, senders));
  if (wanted.length === 0) return 0;

  return recordCaptures(
    db,
    wanted.map((capture) => ({
      captureKey: captureKey(capture.sender, capture.body),
      sender: capture.sender,
      body: capture.body,
      postedAt: new Date(capture.postedAt),
      messageAt: capture.messageAt,
    }))
  );
}

export type ReadOutcome = {
  read: number;
  /** Marked unreadable — something a retry cannot fix. */
  failed: number;
  /** Left pending because the failure was transient. Read again when tapped. */
  deferred: number;
};

/**
 * How long to wait before the second attempt.
 *
 * `gemini-flash-latest` answers 503 "high demand" often enough that one
 * immediate retry turns most of those into a reading the user never knew was
 * at risk. Short, because somebody may be watching the screen; once, because a
 * model that is busy twice in two seconds is busy, and the row then offers to
 * read it again whenever the person likes.
 */
const RETRY_PAUSE_MS = 1_500;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Read the messages that are waiting.
 *
 * ONE AT A TIME AND IN ORDER, oldest first. A bank's messages arrive in the
 * order the money moved, and reading them in that order means the queue reads
 * that way too. Sequential rather than parallel on purpose: a handful of
 * requests fired at once is how a free-tier key earns a 429, and there is no
 * hurry — nothing is waiting on this.
 *
 * A failure marks THAT message and moves on. One unreadable message must not
 * stop the rest, and the reason is stored so the screen can name it.
 */
export async function readPending(
  fallbackCurrency: string,
  model: string,
  guidance = '',
  /**
   * Called after EACH message is settled, not once at the end.
   *
   * A queue of five took one network round trip each and then appeared all at
   * once, several seconds after the first was already known — the app sitting
   * on an answer it had. Reporting per message is what makes a backlog drain
   * visibly rather than arrive as a block.
   */
  onProgress?: () => void,
  options: {
    /**
     * Settings › Learn from past records. Off: nothing is retrieved, nothing
     * earlier is sent, and the prompt is exactly what it was before.
     */
    learnFromHistory?: boolean;
    now?: Date;
    /**
     * Which message is being read RIGHT NOW, and null once it is settled.
     *
     * A message left pending after a failure looks exactly like one in flight
     * — same status, same row — so without this the screen kept a spinner on a
     * message nothing was reading, until the next launch or capture tried again.
     */
    onReading?: (captureId: string | null) => void;
    /**
     * Every message this pass will get to, announced before the first is read.
     *
     * The rest of the queue is `pending` exactly like a message whose read
     * failed, so without this the screen offers a retry on messages nobody has
     * tried yet.
     */
    onQueue?: (captureIds: string[]) => void;
    /** Read just these, if they are still pending. Left out: everything not tried yet. */
    only?: string[];
  } = {}
): Promise<ReadOutcome> {
  const { learnFromHistory = true, now = new Date(), onReading, onQueue, only } = options;
  // Filtered after a wide read: the usual cap would hide a tapped row deep in a backlog.
  const waiting = only
    ? pendingCaptures(db, 500).filter((capture) => only.includes(capture.id))
    : untriedCaptures(db);
  if (waiting.length === 0) return { read: 0, failed: 0, deferred: 0 };
  // Before the key is fetched and the history indexed, so the rows never flash
  // a read button in between. The caller clears it if there turns out to be no key.
  onQueue?.(waiting.map((capture) => capture.id));

  const key = await getGeminiKey();
  if (key === null) {
    // Not an error and not marked as one: the messages stay pending, and the
    // moment a key is added they are read. Marking them unreadable here would
    // bury a queue of perfectly good messages behind a setting.
    return { read: 0, failed: 0, deferred: 0 };
  }

  /**
   * The user's own account names, offered to the model.
   *
   * A bank writes "card ending 0042", which means nothing on its own — the
   * mapping from that to an account lives in the user's guidance, and this is
   * what gives it something real to name.
   */
  const accounts = listAccountsWithBalance(db);
  const accountNames = accounts.map((a) => a.name);
  /**
   * And the user's own categories, exactly as the receipt reader has always
   * offered them. Asking for nothing is why every bank record arrived
   * Uncategorised — which read as the model declining to guess and was the app
   * never putting the question.
   */
  const categories = listCategoriesFlat(db);
  const categoryNames = categories.map((c) => c.name);

  /**
   * The ledger's memory, indexed ONCE for the whole batch.
   *
   * Tens of milliseconds for a full corpus, but it is synchronous work over
   * every note in a year, so it is named for the stall recorder like any other
   * job that loops over the ledger. A failure here costs the hint, never the
   * reading: the message is still read, just without its history.
   */
  let history: HistoryIndex | null = null;
  if (learnFromHistory) {
    try {
      history = trackSync('bank:history', () => buildHistoryIndex(bankHistoryCorpus(db, now)));
    } catch (error) {
      console.warn('[bank] could not index past records', error);
    }
  }

  let read = 0;
  let failed = 0;
  let deferred = 0;

  for (const capture of waiting) {
    // Only records dated before the message: a message read late must not be
    // steered by what was filed after it arrived.
    const past = history ? similarRecords(history, capture.body, capture.postedAt.getTime()) : [];
    onReading?.(capture.id);
    let outcome: ReadOne;
    try {
      outcome = await readOne(
        key,
        model,
        capture.body,
        fallbackCurrency,
        accountNames,
        guidance,
        categoryNames,
        past
      );
    } finally {
      onReading?.(null);
    }

    if (outcome.kind === 'read') {
      const {
        account: _named,
        category: _guessed,
        withdrawal,
        similarTo,
        ...fields
      } = outcome.fields;
      /**
       * Linked only at TWO or more, the same threshold the model is given. The
       * most RECENT one is kept: it carries the label the person uses now.
       */
      const cited = citedRecords(past, similarTo);
      const latest = cited.reduce<PastRecord | null>(
        (best, r) => (best === null || r.occurredAt > best.occurredAt ? r : best),
        null
      );
      markParsed(db, capture.id, {
        ...fields,
        isWithdrawal: withdrawal,
        similarTransactionId: latest?.id ?? null,
        similarCount: latest ? cited.length : null,
        // Resolved here rather than at approval, so the row shows the right card
        // and the record inherits its currency and its fees.
        matchedAccountId: matchAccount(outcome.fields.account, accounts)?.id ?? null,
        /**
         * Matched WITHIN THE RIGHT SIDE of the ledger. Both kinds are offered
         * to the model because a bank sends salary alerts as well as purchases,
         * but "Refunds" as an income category must never come back attached to
         * a debit — the picker would then be showing a category the record's
         * own type does not contain.
         */
        matchedCategoryId:
          matchCategory(
            outcome.fields.category,
            categories.filter(
              (c) => c.kind === (outcome.fields.direction === 'in' ? 'income' : 'expense')
            )
          )?.id ?? null,
      });
      read += 1;
      onProgress?.();
      continue;
    }

    /**
     * A BUSY MODEL MUST NOT BURN THE MESSAGE.
     *
     * Marking it unreadable on a 503 parks it in the queue with an error beside
     * it and nothing to retry it — so a message that would have read perfectly
     * a minute later needs entering by hand forever. Left pending, its row
     * offers to read it again. Not by itself: every new message would then
     * re-send every old failure.
     */
    if (outcome.transient) {
      markDeferred(db, capture.id, outcome.message);
      deferred += 1;
      continue;
    }

    markUnreadable(db, capture.id, outcome.message);
    failed += 1;
    onProgress?.();
  }

  return { read, failed, deferred };
}

type ReadOne =
  | { kind: 'read'; fields: ReturnType<typeof parseBankReading> }
  | { kind: 'failed'; transient: boolean; message: string };

/**
 * One message, with a single retry when the first failure is worth retrying.
 *
 * The retry is here rather than in `gemini.ts` because only the caller knows
 * whether a second attempt is wanted: the receipt reader has a person watching
 * a spinner who can tap again, and this one has nobody watching at all.
 */
async function readOne(
  key: string,
  model: string,
  body: string,
  fallbackCurrency: string,
  accountNames: string[],
  guidance: string,
  categoryNames: string[],
  past: PastRecord[]
): Promise<ReadOne> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const raw = await readBankMessage(
        key,
        model,
        buildBankPrompt(body, accountNames, guidance, categoryNames, past),
        BANK_RESPONSE_SCHEMA
      );
      return { kind: 'read', fields: parseBankReading(raw, fallbackCurrency, past.length) };
    } catch (error) {
      const transient = error instanceof GeminiError && error.transient;
      const message =
        error instanceof GeminiError ? error.message : 'That message could not be read.';

      if (!(error instanceof GeminiError)) {
        console.warn('[bank] reading a message failed', error);
      }

      // Nothing a second attempt would change — a wrong key, a blocked prompt,
      // a reply that was not a reading.
      if (!transient) return { kind: 'failed', transient: false, message };

      // Second time unlucky: leave it for the person to ask rather than sitting
      // here retrying while somebody waits.
      if (attempt === 1) return { kind: 'failed', transient: true, message };

      await pause(RETRY_PAUSE_MS);
    }
  }

  // Unreachable: the loop either returns or exhausts both attempts above.
  return { kind: 'failed', transient: true, message: 'Could not reach Gemini.' };
}
