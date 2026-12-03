import {
  captureDraft,
  needsAPerson,
  rateNeeded,
  type DraftAccount,
  type DraftCapture,
} from './capture-draft';

const ACCOUNTS: DraftAccount[] = [
  { id: 'bank', type: 'bank', currency: 'EGP' },
  { id: 'card', type: 'card', currency: 'EGP' },
  { id: 'cash', type: 'cash', currency: 'EGP' },
  { id: 'usd', type: 'bank', currency: 'USD' },
];

const POSTED = new Date(2026, 7, 13, 14, 5, 9);

const message = (over: Partial<DraftCapture> = {}): DraftCapture => ({
  body: 'Card *1234 charged EGP 85.00 at PAYMOB-*CREME',
  sender: 'CIB',
  merchant: 'PAYMOB-*CREME',
  amountMinor: 8_500,
  currency: 'EGP',
  direction: 'out',
  isWithdrawal: false,
  matchedAccountId: 'card',
  matchedCategoryId: 'coffee',
  postedAt: POSTED,
  ...over,
});

const draftOf = (over: Partial<DraftCapture> = {}, defaultAccountId: string | null = 'bank') =>
  captureDraft(message(over), {
    accounts: ACCOUNTS,
    defaultAccountId,
    like: null,
  });

describe('what a bank message becomes', () => {
  it('keeps the card, the category the model chose, and the moment it arrived', () => {
    const draft = draftOf();
    expect(draft).toMatchObject({
      type: 'expense',
      accountId: 'card',
      toAccountId: null,
      categoryId: 'coffee',
      amountMinor: 8_500,
      currency: 'EGP',
      abroad: null,
    });
    expect(draft.occurredAt).toBe(POSTED);
  });

  it('writes the whole message into the note, not just the shop', () => {
    expect(draftOf().note).toBe('PAYMOB-*CREME\n\nCard *1234 charged EGP 85.00 at PAYMOB-*CREME');
  });

  it('says which earlier records it resembles', () => {
    const draft = captureDraft(message(), {
      accounts: ACCOUNTS,
      defaultAccountId: 'bank',
      like: { count: 4, label: 'Coffee' },
    });
    expect(draft.note.split('\n').slice(0, 2)).toEqual([
      'PAYMOB-*CREME',
      'Like 4 earlier records: Coffee',
    ]);
  });

  it('reads money coming in as income', () => {
    expect(draftOf({ direction: 'in' }).type).toBe('income');
  });

  it('leaves the side open when the message never said', () => {
    expect(draftOf({ direction: null }).type).toBeNull();
  });

  /**
   * Cash out of a machine has not been spent. Filed as an expense it is
   * counted twice — once here, once purchase by purchase later.
   */
  it('turns cash out of a machine into a transfer into cash, with no category', () => {
    const draft = draftOf({
      isWithdrawal: true,
      matchedAccountId: 'bank',
      matchedCategoryId: 'atm',
    });
    expect(draft).toMatchObject({
      type: 'transfer',
      accountId: 'bank',
      toAccountId: 'cash',
      categoryId: null,
    });
  });

  it('falls back to the default account, then the first, when the message named none', () => {
    expect(draftOf({ matchedAccountId: null }).accountId).toBe('bank');
    expect(draftOf({ matchedAccountId: null }, 'cash').accountId).toBe('cash');
    // A default that has since been deleted must not leave the draft empty.
    expect(draftOf({ matchedAccountId: null }, 'gone').accountId).toBe('bank');
  });

  it('marks a purchase in another currency as made abroad, in the currency it named', () => {
    const draft = draftOf({ currency: 'USD', amountMinor: 5_000 });
    expect(draft).toMatchObject({
      abroad: 'USD',
      currency: 'USD',
      amountMinor: 5_000,
    });
  });
});

describe('what "Add it" may write without asking', () => {
  const check = (over: Partial<DraftCapture> = {}, accounts = ACCOUNTS) =>
    needsAPerson(
      captureDraft(message(over), {
        accounts,
        defaultAccountId: 'bank',
        like: null,
      }),
      accounts,
      'EGP'
    );

  it('writes an ordinary purchase in the home currency', () => {
    expect(check()).toBeNull();
  });

  it('writes a withdrawal when there is a cash account to land in', () => {
    expect(check({ isWithdrawal: true, matchedAccountId: 'bank' })).toBeNull();
  });

  it('asks when there is no amount or no side', () => {
    expect(check({ amountMinor: null })).not.toBeNull();
    expect(check({ direction: null })).not.toBeNull();
  });

  // Fifty dollars written as fifty pounds is the mistake this exists for.
  it('asks for the rate on a purchase made abroad', () => {
    expect(check({ currency: 'USD' })).toMatch(/abroad/);
  });

  it('asks for the rate on an account not held in the home currency', () => {
    expect(check({ matchedAccountId: 'usd', currency: 'USD' })).toMatch(/foreign account/);
  });

  it('asks where the cash went when the ledger has no cash account', () => {
    const noCash = ACCOUNTS.filter((a) => a.type !== 'cash');
    expect(check({ isWithdrawal: true, matchedAccountId: 'bank' }, noCash)).toMatch(/cash/);
  });

  it('asks when there is no account at all', () => {
    expect(check({}, [])).toBe('no account');
  });
});

describe('the one rate a draft can be missing', () => {
  const draft = (over: Partial<DraftCapture> = {}) =>
    captureDraft(message(over), { accounts: ACCOUNTS, defaultAccountId: 'bank', like: null });

  it('asks for the rate into the card for a purchase abroad', () => {
    expect(rateNeeded(draft({ currency: 'USD' }), ACCOUNTS, 'EGP')).toEqual({
      kind: 'abroad',
      from: 'USD',
      to: 'EGP',
    });
  });

  it('asks for the rate into the home currency on a foreign account', () => {
    expect(
      rateNeeded(draft({ matchedAccountId: 'usd', currency: 'USD' }), ACCOUNTS, 'EGP')
    ).toEqual({ kind: 'home', from: 'USD', to: 'EGP' });
  });

  it('needs none in the home currency', () => {
    expect(rateNeeded(draft(), ACCOUNTS, 'EGP')).toBeNull();
  });

  // Only a card charges in its own currency and a commission on top.
  // A debit card on a bank account is charged in pounds at the bank's rate
  // too — it just has no commission profile, so no fee row is written.
  it('asks for the rate on a purchase abroad from a bank account too', () => {
    expect(
      rateNeeded(draft({ matchedAccountId: 'bank', currency: 'USD' }), ACCOUNTS, 'EGP')
    ).toEqual({ kind: 'abroad', from: 'USD', to: 'EGP' });
  });

  // Two rates at once is a screen, not a lookup.
  it('leaves a EUR purchase on a USD account to a person', () => {
    const d = draft({ matchedAccountId: 'usd', currency: 'EUR' });
    expect(rateNeeded(d, ACCOUNTS, 'EGP')).toBeNull();
    expect(needsAPerson(d, ACCOUNTS, 'EGP', 50)).not.toBeNull();
  });

  it('is satisfied by a fetched rate, and only a sensible one', () => {
    const d = draft({ currency: 'USD' });
    expect(needsAPerson(d, ACCOUNTS, 'EGP', 48.5)).toBeNull();
    expect(needsAPerson(d, ACCOUNTS, 'EGP', 0)).not.toBeNull();
    expect(needsAPerson(d, ACCOUNTS, 'EGP', Number.NaN)).not.toBeNull();
  });

  it('does not let a rate excuse a missing cash account', () => {
    const noCash = ACCOUNTS.filter((a) => a.type !== 'cash');
    const d = captureDraft(message({ isWithdrawal: true, matchedAccountId: 'bank' }), {
      accounts: noCash,
      defaultAccountId: 'bank',
      like: null,
    });
    expect(needsAPerson(d, noCash, 'EGP', 1)).not.toBeNull();
  });
});
