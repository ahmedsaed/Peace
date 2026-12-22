/**
 * Turning a bank message into a record — for BOTH ways of doing it.
 *
 * The record screen opens with `draftForCapture`; "Add it" calls
 * `addFromCapture`, which writes that same draft through the same writers the
 * record screen's Save uses and marks the message saved the same way, after
 * the write. See `lib/capture-draft.ts` for why there is one path and not two.
 */

import { type BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';

import { historyLabel } from '../../lib/bank-history';
import { captureDraft, needsAPerson, rateNeeded, type CaptureDraft } from '../../lib/capture-draft';
import { fetchRate } from '../../lib/fx';
import * as schema from '../schema';
import type { BankCapture } from '../schema';
import { listAccountsWithBalance } from './accounts';
import { createCardPurchase } from './card';
import { getCapture, markSaved, similarSource } from './bank-captures';
import { createRecord, createTransfer } from './transactions';

type Db = BaseSQLiteDatabase<'sync', unknown, typeof schema>;

/** The draft a message becomes, with the ledger lookups it needs done here. */
export function draftForCapture(
  db: Db,
  capture: BankCapture,
  defaultAccountId: string | null
): CaptureDraft {
  /**
   * Earlier records the model said were the same counterparty, named the way
   * the person names them NOW — the linked record's first line, which is what
   * people rename ("Mum"), or its category.
   */
  const linked = capture.similarTransactionId
    ? similarSource(db, capture.similarTransactionId)
    : undefined;
  const like =
    linked && capture.similarCount
      ? {
          count: capture.similarCount,
          label: historyLabel(linked.note, linked.category),
        }
      : null;
  return captureDraft(capture, {
    accounts: listAccountsWithBalance(db),
    defaultAccountId,
    like,
  });
}

/**
 * Can "Add it" write this message without opening it?
 *
 * With `autoRate`, a draft whose ONLY gap is one exchange rate counts as yes:
 * the rate is fetched as it is added, and a failed fetch opens the record
 * screen instead — the same place it would have gone without the setting.
 */
export function canAddDirectly(
  db: Db,
  capture: BankCapture,
  defaultAccountId: string | null,
  homeCurrency: string,
  autoRate = false
): boolean {
  const draft = draftForCapture(db, capture, defaultAccountId);
  const accounts = listAccountsWithBalance(db);
  if (needsAPerson(draft, accounts, homeCurrency) === null) return true;
  return autoRate && rateNeeded(draft, accounts, homeCurrency) !== null;
}

/**
 * Write the message's draft as it stands, or say why a person must finish it.
 *
 * Returns the new record's id, or null with nothing written — the caller opens
 * the record screen instead, which starts from this very draft.
 */
export function addFromCapture(
  db: Db,
  capture: BankCapture,
  {
    defaultAccountId,
    homeCurrency,
    rate = null,
  }: {
    defaultAccountId: string | null;
    homeCurrency: string;
    /** The rate `rateNeeded` asked for, when the draft needs one. */
    rate?: number | null;
  }
): string | null {
  const draft = draftForCapture(db, capture, defaultAccountId);
  const accounts = listAccountsWithBalance(db);
  if (needsAPerson(draft, accounts, homeCurrency, rate) !== null) return null;
  const need = rateNeeded(draft, accounts, homeCurrency);

  // Checked by needsAPerson; restated for the type system.
  const accountId = draft.accountId!;
  const amountMinor = draft.amountMinor!;
  const note = draft.note.trim() || null;

  // Same writers, same arguments as the record screen's Save.
  const savedId =
    need?.kind === 'abroad'
      ? // The settled charge AND the card's commission, as Save writes them.
        createCardPurchase(db, {
          accountId,
          categoryId: draft.categoryId,
          amountMinor,
          originalCurrency: need.from,
          fxRate: rate!,
          homeCurrency,
          note,
          occurredAt: draft.occurredAt,
        }).purchase.id
      : draft.type === 'transfer'
        ? createTransfer(db, {
            fromAccountId: accountId,
            toAccountId: draft.toAccountId!,
            amountMinor,
            currency: draft.currency,
            fxRate: 1,
            homeCurrency,
            note,
            occurredAt: draft.occurredAt,
          }).out.id
        : createRecord(db, {
            type: draft.type as 'expense' | 'income',
            accountId,
            categoryId: draft.categoryId,
            amountMinor,
            currency: draft.currency,
            fxRate: need?.kind === 'home' ? rate! : 1,
            homeCurrency,
            note,
            occurredAt: draft.occurredAt,
          }).id;

  // After the write, never before: marking first and then failing to save
  // loses the message.
  markSaved(db, capture.id, savedId);
  return savedId;
}

/**
 * "Add it" with Settings › Artificial intelligence › Bank messages › *Fetch exchange rates* on.
 *
 * Fetches the one rate the draft lacks, then writes it exactly as
 * `addFromCapture` would. NEVER LOAD-BEARING: a failed fetch writes nothing and
 * returns null, so the caller opens the record screen — where the rate field
 * says why and stays typeable — exactly as it would without the setting.
 */
export async function addFromCaptureFetchingRate(
  db: Db,
  capture: BankCapture,
  options: { defaultAccountId: string | null; homeCurrency: string },
  fetchImpl: typeof fetchRate = fetchRate
): Promise<string | null> {
  const draft = draftForCapture(db, capture, options.defaultAccountId);
  const need = rateNeeded(draft, listAccountsWithBalance(db), options.homeCurrency);
  if (!need) return addFromCapture(db, capture, options);
  let rate: number;
  try {
    rate = (await fetchImpl(need.from, need.to)).rate;
  } catch {
    // fetchRate has already warned with the real error.
    return null;
  }
  // Read again: the message may have been saved or dismissed while the
  // request was out, and adding it twice is the one thing this must not do.
  const fresh = getCapture(db, capture.id);
  if (!fresh || fresh.status !== 'parsed') return null;
  return addFromCapture(db, fresh, { ...options, rate });
}
