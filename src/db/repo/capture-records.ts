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
import { captureDraft, needsAPerson, type CaptureDraft } from '../../lib/capture-draft';
import * as schema from '../schema';
import type { BankCapture } from '../schema';
import { listAccountsWithBalance } from './accounts';
import { markSaved, similarSource } from './bank-captures';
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

/** Can "Add it" write this message without asking anything? */
export function canAddDirectly(
  db: Db,
  capture: BankCapture,
  defaultAccountId: string | null,
  homeCurrency: string
): boolean {
  const draft = draftForCapture(db, capture, defaultAccountId);
  return needsAPerson(draft, listAccountsWithBalance(db), homeCurrency) === null;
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
  { defaultAccountId, homeCurrency }: { defaultAccountId: string | null; homeCurrency: string }
): string | null {
  const draft = draftForCapture(db, capture, defaultAccountId);
  if (needsAPerson(draft, listAccountsWithBalance(db), homeCurrency) !== null) return null;

  // Checked by needsAPerson; restated for the type system.
  const accountId = draft.accountId!;
  const amountMinor = draft.amountMinor!;
  const note = draft.note.trim() || null;

  // Same writers, same arguments as the record screen's Save for a new record
  // in the home currency — the only kind `needsAPerson` lets through.
  const savedId =
    draft.type === 'transfer'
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
          fxRate: 1,
          homeCurrency,
          note,
          occurredAt: draft.occurredAt,
        }).id;

  // After the write, never before: marking first and then failing to save
  // loses the message.
  markSaved(db, capture.id, savedId);
  return savedId;
}
