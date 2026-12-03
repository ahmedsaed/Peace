import { sql, type SQL } from 'drizzle-orm';

import { accounts, transactions } from '../schema';

/**
 * What a row counts towards.
 *
 * There are now two reasons a row is not ordinary spending — it is a transfer
 * leg, or it is a balance correction — and they do not have the same
 * consequences. Written out by hand at each query, that is six places to keep
 * in step and one of them will eventually be missed; the miss shows up as a
 * category screen quietly disagreeing with a header, which is the kind of bug
 * that survives review because both numbers look plausible.
 *
 * So the rules live here, once, and every total imports one of them.
 */

/**
 * Counts towards INCOME and EXPENSE.
 *
 * Excludes both:
 *   - transfer legs, because moving money between your own accounts is neither
 *     earning nor spending, and counting it inflates both sides equally;
 *   - adjustments, because a correction is not a purchase. Counting one would
 *     drop a category's worth of phantom spending into whichever month you
 *     happened to reconcile in.
 */
export function countsAsSpending(): SQL {
  return sql`${transactions.transferPairId} is null and ${transactions.isAdjustment} = 0`;
}

/**
 * Counts towards the running POSITION — what you are holding.
 *
 * Excludes transfer legs and nothing else. An adjustment belongs here: it is
 * real money, and leaving it out would put the Accounts screen and the Records
 * header permanently at odds with no way to tell which was wrong.
 *
 * Transfers are excluded rather than left in to cancel. They would cancel, but
 * only while both legs are valuable in the home currency — one leg on a dollar
 * account and one on a pound account leaves half a transfer in the total.
 */
export function movesPosition(): SQL {
  return sql`${transactions.transferPairId} is null`;
}

/**
 * Counts towards "NOW" — the money you can SPEND.
 *
 * `movesPosition` asked "what are you holding?"; once an account can be SET
 * ASIDE (an emergency fund, put away on purpose) that stops being the same
 * question. Its balance stays out of "Now", so a row counts here when:
 *
 *   - it is on an account that is NOT set aside, and
 *   - it is not a transfer leg — UNLESS the other leg is on a set-aside
 *     account. Moving money into the fund is money leaving what you can spend,
 *     and taking it back is money returning; both move "Now" without being
 *     income or expense. A transfer between two counted accounts still
 *     cancels, and is left out for the reason `movesPosition` gives.
 *
 * What happens INSIDE a set-aside account — interest, or an emergency paid
 * straight from it — is still income and expense (`countsAsSpending` knows
 * nothing about accounts, on purpose). It just never touches "Now", which is
 * right: the money you can spend did not change.
 *
 * With nothing set aside this is exactly `movesPosition`, which is what keeps
 * every ledger that never uses the switch where it was. `carry.test.ts` holds
 * the identity: brought forward plus the month equals the counted accounts.
 */
export function movesSpendable(): SQL {
  return sql`exists (select 1 from ${accounts} a
      where a.id = ${transactions.accountId} and a.set_aside = 0)
    and (${transactions.transferPairId} is null
      or exists (select 1 from ${transactions} t2
        inner join ${accounts} a2 on a2.id = t2.account_id
        where t2.transfer_pair_id = ${transactions.transferPairId}
          and t2.id <> ${transactions.id}
          and a2.set_aside = 1))`;
}

/**
 * WHICH SIDE OF THE LEDGER a row belongs to.
 *
 * Until refunds existed, the sign of `amount_minor` answered this on its own:
 * negative was spending, positive was earning. A refund breaks that — it is
 * money coming back, but it belongs to the expense side so it can net against
 * the category it reverses. Return E£800 of shoes and count it as income and
 * the month reports E£800 more income than you earned AND E£800 more expense
 * than you spent; the net is right, which is exactly why the bug survives.
 *
 * So the side is decided here, once, and NEVER by a bare `amount < 0` again.
 */
export function onExpenseSide(): SQL {
  return sql`${transactions.isAdjustment} = 0
    and (${transactions.amountMinor} < 0 or ${transactions.isRefund} = 1)`;
}

export function onIncomeSide(): SQL {
  return sql`${transactions.isAdjustment} = 0
    and ${transactions.amountMinor} > 0
    and ${transactions.isRefund} = 0`;
}

/**
 * Counts towards ONE ACCOUNT's balance.
 *
 * Everything does, including both transfer legs and adjustments: every row on
 * an account moved that account, which is the whole definition of a balance
 * being derived rather than stored.
 */
export function movesAccountBalance(): SQL {
  return sql`1 = 1`;
}

export type LedgerSide = 'expense' | 'income' | 'transfer' | 'correction';

/**
 * The same question as `onExpenseSide` / `onIncomeSide`, asked in JAVASCRIPT.
 *
 * The SQL rules above were written first, and the sign test then survived in
 * four JavaScript callers that had to answer the same question without a query.
 * Three were found by an E2E flow; the fourth was the CSV export, which
 * cheerfully wrote every refund out as `income` — so a spreadsheet built from a
 * Peace export reported more income than was earned and more expense than was
 * spent, with a net that came out right and hid it.
 *
 * Having the rule in SQL only is what made that possible. It lives in both
 * languages now, in one file, and the ORDER is the rule: a row's sign means
 * nothing until transfers, corrections and refunds have been taken out of the
 * way.
 *
 * A refund is deliberately reported as `expense` rather than as a fifth kind.
 * Its amount is positive, so summing the expense side NETS — which is the whole
 * point of the feature, and what anyone filtering a spreadsheet by
 * `type = expense` will expect. Whether a particular row was a refund is
 * carried alongside, never in place of, its side.
 */
export function ledgerSide(row: {
  transferPairId?: string | null;
  /**
   * The SAME question as `transferPairId`, asked by a row that has already
   * answered it.
   *
   * `RecordRow` carries `isTransfer` and drops the pair id, so a caller handing
   * one of those over matched no branch at all and every transfer came back as
   * expense or income by its sign — typechecking perfectly, because these
   * fields are optional. Accepting both is what stops this rule acquiring a
   * fifth hand-written copy for the row shape that does not happen to fit.
   */
  isTransfer?: boolean | null;
  isAdjustment?: boolean | null;
  isRefund?: boolean | null;
  amountMinor: number;
}): LedgerSide {
  if (row.transferPairId || row.isTransfer) return 'transfer';
  if (row.isAdjustment) return 'correction';
  if (row.isRefund) return 'expense';
  return row.amountMinor < 0 ? 'expense' : 'income';
}
