/**
 * @jest-environment node
 */
import { createTestDb, type TestDb } from '../../test/db';
import { augustNoon as at } from '../../test/dates';
import { createAccount } from './accounts';
import { getCapture, markParsed, pendingCaptures, recordCaptures } from './bank-captures';
import { createCategory } from './categories';
import {
  addFromCapture,
  addFromCaptureFetchingRate,
  canAddDirectly,
  draftForCapture,
} from './capture-records';
import { RateError, type FetchedRate } from '../../lib/fx';
import { BANK_FEES_CATEGORY } from './card';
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

describe('fetching the rate as it is added', () => {
  function withCard() {
    const db = ledger();
    // 3% on anything foreign, as an Egyptian card might charge.
    createAccount(db, {
      id: 'card',
      name: 'Card',
      type: 'card',
      currency: 'EGP',
      foreignFeeBp: 300,
    });
    createAccount(db, { id: 'usd', name: 'Dollars', type: 'bank', currency: 'USD' });
    // Where the commission row is filed; seeded on a real install.
    createCategory(db, { id: BANK_FEES_CATEGORY, name: 'Bank fees' });
    return db;
  }
  const answer = (rate: number, base: string, quote: string): FetchedRate => ({
    rate,
    date: '2026-08-13',
    base,
    quote,
  });
  const rateOf = (rate: number) =>
    jest.fn(async (base: string, quote: string) => answer(rate, base, quote));
  const OPTIONS = { defaultAccountId: 'bank', homeCurrency: 'EGP' };

  it('offers Add it for a foreign message only when the setting is on', () => {
    const db = withCard();
    const capture = parsed(db, { currency: 'USD', matchedAccountId: 'card', amountMinor: 5_000 });
    expect(canAddDirectly(db, capture, 'bank', 'EGP', false)).toBe(false);
    expect(canAddDirectly(db, capture, 'bank', 'EGP', true)).toBe(true);
  });

  it('writes a purchase abroad as the settled charge plus the card commission', async () => {
    const db = withCard();
    const capture = parsed(db, { currency: 'USD', matchedAccountId: 'card', amountMinor: 5_000 });
    const fetchRate = rateOf(50);

    const id = await addFromCaptureFetchingRate(db, capture, OPTIONS, fetchRate);

    expect(fetchRate).toHaveBeenCalledWith('USD', 'EGP');
    const rows = allRows(db);
    // $50.00 at 50 is EGP 2,500.00; 3% of that is EGP 75.00.
    expect(rows.map((r) => r.amountMinor).sort((a, b) => a - b)).toEqual([-250_000, -7_500]);
    expect(getRecord(db, id!)).toMatchObject({ categoryId: 'coffee', amountMinor: -250_000 });
    expect(getCapture(db, capture.id)).toMatchObject({ status: 'saved', transactionId: id });
  });

  // A debit card on a bank account: settled in pounds, no commission row.
  it('writes a purchase abroad from a bank account as one settled charge', async () => {
    const db = withCard();
    const capture = parsed(db, { currency: 'USD', matchedAccountId: 'bank', amountMinor: 1_250 });

    const id = await addFromCaptureFetchingRate(db, capture, OPTIONS, rateOf(50));

    expect(allRows(db)).toHaveLength(1);
    expect(getRecord(db, id!)).toMatchObject({
      accountId: 'bank',
      amountMinor: -62_500,
      currency: 'EGP',
      originalAmountMinor: 1_250,
      originalCurrency: 'USD',
    });
  });

  it('writes a record on a foreign account with the rate into the home currency', async () => {
    const db = withCard();
    const capture = parsed(db, { currency: 'USD', matchedAccountId: 'usd', amountMinor: 5_000 });

    const id = await addFromCaptureFetchingRate(db, capture, OPTIONS, rateOf(50));

    expect(getRecord(db, id!)).toMatchObject({
      accountId: 'usd',
      amountMinor: -5_000,
      currency: 'USD',
      fxRate: 50,
    });
  });

  // Never load-bearing: no rate, nothing written, and the screen takes over.
  it('writes nothing when the rate cannot be fetched', async () => {
    const db = withCard();
    const capture = parsed(db, { currency: 'USD', matchedAccountId: 'card' });
    const failing = jest.fn(async (_base: string, _quote: string): Promise<FetchedRate> => {
      throw new RateError('Could not reach the rate service.');
    });

    expect(await addFromCaptureFetchingRate(db, capture, OPTIONS, failing)).toBeNull();
    expect(allRows(db)).toHaveLength(0);
    expect(getCapture(db, capture.id)?.status).toBe('parsed');
  });

  it('does not fetch anything for a message in the home currency', async () => {
    const db = withCard();
    const capture = parsed(db);
    const fetchRate = rateOf(50);

    expect(await addFromCaptureFetchingRate(db, capture, OPTIONS, fetchRate)).not.toBeNull();
    expect(fetchRate).not.toHaveBeenCalled();
  });

  // Saved by another tap while the request was out: once is enough.
  it('does not add a message twice', async () => {
    const db = withCard();
    const capture = parsed(db, { currency: 'USD', matchedAccountId: 'card' });
    const slow = jest.fn(async (base: string, quote: string) => {
      addFromCapture(db, capture, { ...OPTIONS, rate: 50 });
      return answer(50, base, quote);
    });

    expect(await addFromCaptureFetchingRate(db, capture, OPTIONS, slow)).toBeNull();
    expect(allRows(db)).toHaveLength(2);
  });
});
