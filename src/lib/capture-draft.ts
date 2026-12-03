/**
 * What a bank message becomes: the ONE answer, for every way of saving it.
 *
 * There are two ways to turn a message into a record — open it and press Save,
 * or long-press it and choose "Add it" — and they used to be two separate
 * pieces of code. They drifted exactly as two copies do: Add it never learnt
 * that a message has a category (so the category learnt from past records was
 * thrown away on the quickest path), wrote only the shop's name as the note,
 * filed an ATM withdrawal as spending (counting the cash twice), and wrote a
 * "USD 50" message on a pound card as fifty pounds.
 *
 * Now the record screen OPENS with this draft and Add it SAVES this draft,
 * through the same repository writers, so a rule added here reaches both.
 *
 * Pure: the database lookups it needs are handed in.
 */

import { captureNote } from './bank-sms';
import { type AccountKind } from './liability';

/** The fields of a capture the draft reads. */
export type DraftCapture = {
  body: string;
  sender: string;
  merchant: string | null;
  amountMinor: number | null;
  currency: string | null;
  direction: 'out' | 'in' | null;
  isWithdrawal: boolean;
  matchedAccountId: string | null;
  matchedCategoryId: string | null;
  postedAt: Date;
};

export type DraftAccount = { id: string; type: AccountKind; currency: string; setAside?: boolean };

export type CaptureDraft = {
  /** A withdrawal is a TRANSFER into cash, never spending. Null when unread. */
  type: 'expense' | 'income' | 'transfer' | null;
  accountId: string | null;
  /** Where cash out of a machine lands. Null when the ledger has no cash account. */
  toAccountId: string | null;
  categoryId: string | null;
  /** Positive minor units in `currency`, or null when no amount was read. */
  amountMinor: number | null;
  currency: string;
  /**
   * The message named a currency the account is not held in: a card purchase
   * made abroad, which needs the bank's rate and the card's commission.
   */
  abroad: string | null;
  note: string;
  /** When the notification arrived — never a date read out of the text. */
  occurredAt: Date;
};

export function captureDraft(
  capture: DraftCapture,
  ctx: {
    accounts: DraftAccount[];
    defaultAccountId: string | null;
    /** Earlier records the model said were the same counterparty, if any. */
    like: { count: number; label: string | null } | null;
  }
): CaptureDraft {
  const { accounts } = ctx;
  // The card the message named; else the preferred account if it still exists;
  // else the first. A deleted default must not leave the draft with nothing.
  const account =
    accounts.find((a) => a.id === capture.matchedAccountId) ??
    accounts.find((a) => a.id === ctx.defaultAccountId) ??
    // An emergency fund is never the guess for a message that named no card.
    accounts.find((a) => !a.setAside) ??
    accounts[0] ??
    null;

  const type = capture.isWithdrawal
    ? 'transfer'
    : capture.direction === 'in'
      ? 'income'
      : capture.direction === 'out'
        ? 'expense'
        : null;

  // Cash out of a machine lands in cash: right nearly always, one tap to change.
  const cash = capture.isWithdrawal
    ? accounts.find((a) => a.type === 'cash' && !a.setAside && a.id !== account?.id)
    : undefined;

  const accountCurrency = account?.currency ?? null;
  const abroad =
    capture.currency && accountCurrency && capture.currency !== accountCurrency
      ? capture.currency
      : null;

  return {
    type,
    accountId: account?.id ?? null,
    toAccountId: cash?.id ?? null,
    // A transfer has no category; anything else keeps the one the model chose.
    categoryId: type === 'transfer' ? null : capture.matchedCategoryId,
    amountMinor: capture.amountMinor,
    // In the currency the MESSAGE named — scaling "USD 50.00" by the account's
    // decimals is how fifty dollars becomes fifty pounds.
    currency: capture.currency ?? accountCurrency ?? '',
    abroad,
    note: captureNote(capture, ctx.like),
    occurredAt: capture.postedAt,
  };
}

/**
 * The one exchange rate a draft is missing, when a rate is ALL it is missing.
 *
 * - `abroad`: a purchase in another currency on an account held in the home
 *   currency — the rate into the account's currency, what the bank settles in.
 *   Card or debit card on a bank account alike (`createCardPurchase`); only an
 *   account with a commission profile gets a fee row.
 * - `home`: a record on an account held in another currency — the rate into
 *   the home currency, for reporting.
 *
 * Anything needing two rates at once, or a rate for a transfer, is left to a
 * person: that is two numbers on one screen, not a lookup.
 */
export type RateNeed = { kind: 'abroad' | 'home'; from: string; to: string };

export function rateNeeded(
  draft: CaptureDraft,
  accounts: DraftAccount[],
  homeCurrency: string
): RateNeed | null {
  if (draft.amountMinor === null || draft.type === null) return null;
  const account = accounts.find((a) => a.id === draft.accountId);
  if (!account) return null;
  const home = homeCurrency.toUpperCase();
  const accountHome = account.currency.toUpperCase() === home;
  if (draft.abroad) {
    return draft.type === 'expense' && accountHome
      ? { kind: 'abroad', from: draft.abroad, to: account.currency }
      : null;
  }
  if (!accountHome && draft.type !== 'transfer') {
    return { kind: 'home', from: account.currency, to: homeCurrency };
  }
  return null;
}

/**
 * Why a draft cannot be written without a person, or null when it can.
 *
 * "Add it" writes only what needs no decision. Each reason is something the
 * record screen asks for — an amount, an exchange rate, where the cash went —
 * so the answer is to open it there with the same draft, never to guess.
 */
export function needsAPerson(
  draft: CaptureDraft,
  accounts: DraftAccount[],
  homeCurrency: string,
  /** A fetched rate for exactly what `rateNeeded` asked for, if one was fetched. */
  rate: number | null = null
): string | null {
  if (draft.amountMinor === null || draft.type === null) return 'nothing to write yet';
  const account = accounts.find((a) => a.id === draft.accountId);
  if (!account) return 'no account';
  const rateIsAnswer =
    rate !== null && Number.isFinite(rate) && rate > 0 && rateNeeded(draft, accounts, homeCurrency);
  if (draft.abroad) return rateIsAnswer ? null : 'spent abroad: needs the rate';
  const home = homeCurrency.toUpperCase();
  if (account.currency.toUpperCase() !== home) {
    return rateIsAnswer ? null : 'foreign account: needs the rate';
  }
  if (draft.type === 'transfer') {
    const to = accounts.find((a) => a.id === draft.toAccountId);
    if (!to) return 'no cash account to move it to';
    if (to.currency.toUpperCase() !== home) return 'foreign cash account: needs the rate';
  }
  return null;
}
