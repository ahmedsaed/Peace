/**
 * @jest-environment node
 */
import { createTestDb, type TestDb } from '../../test/db';
import { augustNoon as at } from '../../test/dates';
import { createAccount } from './accounts';
import { getCapture, markParsed, pendingCaptures, recordCaptures } from './bank-captures';
import { createCategory } from './categories';
import { addFromCapture, canAddDirectly, draftForCapture } from './capture-records';
import { transactions } from '../schema';
import { createRecord, getRecord } from './transactions';

const allRows = (db: TestDb) => db.select().from(transactions).all();

const HOME = { defaultAccountId: 'bank', homeCurrency: 'EGP' };

function ledger() {
  const { db } = createTestDb();
  createAccount(db, {
    id: 'bank',
    name: 'Bank',
    type: 'bank',
    currency: 'EGP',
  });
  createAccount(db, {
    id: 'cash',
    name: 'Cash',
    type: 'cash',
    currency: 'EGP',
  });
  createCategory(db, { id: 'coffee', name: 'Coffee' });
  return db;
}

function parsed(db: TestDb, over: Record<string, unknown> = {}) {
  recordCaptures(db, [
    {
      captureKey: 'k',
      sender: 'CIB',
      body: 'Card charged EGP 85.00 at PAYMOB-*CREME',
      postedAt: at(13),
    },
  ]);
  const [pending] = pendingCaptures(db);
  markParsed(db, pending.id, {
    amountMinor: 8_500,
    currency: 'EGP',
    direction: 'out',
    merchant: 'PAYMOB-*CREME',
    matchedAccountId: 'bank',
    matchedCategoryId: 'coffee',
    isWithdrawal: false,
    ...over,
  });
  return getCapture(db, pending.id)!;
}

describe('adding a bank message without opening it', () => {
  it('writes what the record screen would open with, and marks the message saved', () => {
    const db = ledger();
    const capture = parsed(db);
    const draft = draftForCapture(db, capture, 'bank');

    const id = addFromCapture(db, capture, HOME)!;

    const row = getRecord(db, id)!;
    expect(row).toMatchObject({
      accountId: 'bank',
      categoryId: 'coffee',
      amountMinor: -8_500,
      note: draft.note,
    });
    expect(row.occurredAt).toEqual(capture.postedAt);
    expect(getCapture(db, capture.id)).toMatchObject({
      status: 'saved',
      transactionId: id,
    });
  });

  it('carries the earlier records it resembles into the note', () => {
    const db = ledger();
    const past = createRecord(db, {
      type: 'expense',
      accountId: 'bank',
      categoryId: 'coffee',
      amountMinor: 9_000,
      note: 'Creme',
      occurredAt: at(2),
    });
    const capture = parsed(db, {
      similarTransactionId: past.id,
      similarCount: 3,
    });

    const row = getRecord(db, addFromCapture(db, capture, HOME)!)!;

    expect(row.note).toContain('Like 3 earlier records: Coffee');
  });

  // Counted as spending, the cash would be counted twice.
  it('files cash out of a machine as a transfer into cash', () => {
    const db = ledger();
    const capture = parsed(db, {
      isWithdrawal: true,
      matchedCategoryId: null,
      merchant: 'ATM',
    });

    addFromCapture(db, capture, HOME);

    const rows = allRows(db);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.transferPairId !== null)).toBe(true);
    expect(rows.find((r) => r.accountId === 'cash')?.amountMinor).toBe(8_500);
  });

  it('writes nothing for a purchase abroad, which needs the rate', () => {
    const db = ledger();
    const capture = parsed(db, { currency: 'USD' });

    expect(canAddDirectly(db, capture, 'bank', 'EGP')).toBe(false);
    expect(addFromCapture(db, capture, HOME)).toBeNull();

    expect(allRows(db)).toHaveLength(0);
    expect(getCapture(db, capture.id)?.status).toBe('parsed');
  });
});
