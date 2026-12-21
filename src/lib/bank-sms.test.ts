import {
  BANK_RESPONSE_SCHEMA,
  BankSmsError,
  EMPTY_BANK_READING,
  buildBankPrompt,
  captureNote,
  captureKey,
  isUsableReading,
  matchAccount,
  matchesSender,
  parseBankReading,
  parseCaptures,
} from './bank-sms';
import type { PastRecord } from './bank-history';

/**
 * WHICH MESSAGES ARE EVEN LOOKED AT.
 *
 * The forgiving direction is chosen deliberately: a bank message that is not
 * read is a record silently never offered, while one read that should not have
 * been is a single junk proposal dismissed with a tap.
 */
describe('deciding whose messages to read', () => {
  it('matches the bank however the sender happens to be spelled', () => {
    // The same bank arrives under all of these depending on the route.
    for (const sender of ['CIB', 'CIB Bank', 'CIB-Alerts', 'cib']) {
      expect(matchesSender(sender, ['CIB'])).toBe(true);
    }
  });

  it('ignores case and surrounding space in both directions', () => {
    expect(matchesSender('  QNB ALAHLI ', ['qnb'])).toBe(true);
    expect(matchesSender('qnb', ['  QNB  '])).toBe(true);
  });

  it('reads nothing from a sender that is not on the list', () => {
    expect(matchesSender('Mum', ['CIB', 'QNB'])).toBe(false);
    expect(matchesSender('Vodafone', ['CIB'])).toBe(false);
  });

  it('reads nothing at all when the list is empty', () => {
    // The feature is off until the user names a bank. An empty list must never
    // mean "everything" — that would send every text message they receive to
    // Google the moment they granted the permission.
    expect(matchesSender('CIB', [])).toBe(false);
  });

  it('ignores a blank sender or a blank entry', () => {
    expect(matchesSender('   ', ['CIB'])).toBe(false);
    // A blank entry is a substring of everything and would match every message.
    expect(matchesSender('Mum', ['', '   '])).toBe(false);
  });
});

/**
 * A messaging app re-posts a whole conversation when the next message lands, so
 * the same text is captured again AFTER a drain has already cleared the store.
 */
describe('recognising a message already seen', () => {
  it('is stable for the same sender and body', () => {
    expect(captureKey('CIB', 'Purchase of EGP 450')).toBe(captureKey('CIB', 'Purchase of EGP 450'));
  });

  it('ignores case and surrounding space in the sender', () => {
    expect(captureKey(' cib ', 'Purchase of EGP 450')).toBe(captureKey('CIB', 'Purchase of EGP 450'));
  });

  it('differs when the message differs', () => {
    expect(captureKey('CIB', 'Purchase of EGP 450')).not.toBe(
      captureKey('CIB', 'Purchase of EGP 451')
    );
  });

  it('differs when the sender differs', () => {
    expect(captureKey('CIB', 'same text')).not.toBe(captureKey('QNB', 'same text'));
  });

  it('is always eight hex characters', () => {
    // Including for inputs that hash to a small number, which is where a
    // missing pad shows up as a key of a different length.
    for (const body of ['', 'a', 'x'.repeat(500)]) {
      expect(captureKey('CIB', body)).toMatch(/^[0-9a-f]{8}$/);
    }
  });
});

describe('reading what the native side handed over', () => {
  const entry = {
    sender: 'CIB',
    body: 'Purchase of EGP 450.00',
    packageName: 'com.google.android.apps.messaging',
    postedAt: 1_760_000_000_000,
  };

  it('parses a normal drain', () => {
    expect(parseCaptures(JSON.stringify([entry]))).toEqual([entry]);
  });

  it('keeps the time the messaging app gave, and drops one that is not a time', () => {
    const timed = { ...entry, messageAt: 1_759_999_999_000 };
    expect(parseCaptures(JSON.stringify([timed]))).toEqual([timed]);
    expect(parseCaptures(JSON.stringify([{ ...entry, messageAt: 'noon' }]))).toEqual([entry]);
    expect(parseCaptures(JSON.stringify([{ ...entry, messageAt: 0 }]))).toEqual([entry]);
  });

  it('returns nothing for an empty store', () => {
    expect(parseCaptures('[]')).toEqual([]);
  });

  /**
   * The drain has ALREADY cleared the store by the time this runs, so there is
   * nothing to retry from. One malformed entry must cost that entry and no more.
   */
  it('drops a malformed entry rather than losing the whole drain', () => {
    const json = JSON.stringify([entry, { sender: 'CIB' }, null, 42, { ...entry, sender: '  ' }]);
    expect(parseCaptures(json)).toEqual([entry]);
  });

  it('survives a store that is not JSON at all', () => {
    expect(parseCaptures('not json')).toEqual([]);
    expect(parseCaptures('{"not":"an array"}')).toEqual([]);
  });

  it('trims the strings it keeps', () => {
    const [parsed] = parseCaptures(JSON.stringify([{ ...entry, sender: ' CIB ', body: ' hi ' }]));
    expect(parsed.sender).toBe('CIB');
    expect(parsed.body).toBe('hi');
  });
});

/**
 * The model is a typist here too. These are the replies it actually produces,
 * including the ones that would put a wrong number in a ledger.
 */
describe('reading what came back', () => {
  const good = {
    amount: 450.5,
    currency: 'EGP',
    direction: 'out',
    merchant: 'CARREFOUR',
  };

  it('turns a clean reply into fields a record can use', () => {
    expect(parseBankReading(good)).toEqual({
      amountMinor: 45_050,
      currency: 'EGP',
      direction: 'out',
      merchant: 'CARREFOUR',
      account: null,
      category: null,
      withdrawal: false,
      similarTo: [],
    });
  });

  /**
   * THE ONE THAT MATTERS MOST. Direction is read from the message's words; a
   * value that is not one of the two is not a direction, and guessing would be
   * how a refund becomes income.
   */
  it('accepts only the two directions it asked for', () => {
    expect(parseBankReading({ ...good, direction: 'in' }).direction).toBe('in');
    for (const direction of ['debit', 'OUT', '', null, 1, true]) {
      expect(parseBankReading({ ...good, direction }).direction).toBeNull();
    }
  });

  it('keeps the amount unsigned whatever sign the model puts on it', () => {
    // The side of the ledger is `direction`'s business, never a sign's.
    expect(parseBankReading({ ...good, amount: -450.5 }).amountMinor).toBe(45_050);
  });

  it('respects how many decimal places the currency has', () => {
    expect(parseBankReading({ ...good, amount: 1200, currency: 'JPY' }).amountMinor).toBe(1200);
    expect(parseBankReading({ ...good, amount: 12.345, currency: 'KWD' }).amountMinor).toBe(12_345);
  });

  it('drops an amount that is not a usable number', () => {
    for (const amount of ['450', null, NaN, Infinity, 0, 1e12, {}]) {
      expect(parseBankReading({ ...good, amount }).amountMinor).toBeNull();
    }
  });

  /**
   * A field nothing reads must not be asked for.
   *
   * The card tail was read, stored, and used by nothing — the account NAME is
   * what resolves to an account, and the raw message is on the review sheet for
   * anyone wanting the digits. Anything extra the model volunteers is dropped
   * here rather than carried, so it cannot quietly acquire a meaning later.
   */
  it('keeps nothing the reading has no field for', () => {
    expect(parseBankReading({ ...good, accountTail: '0042' })).not.toHaveProperty('accountTail');
  });

  it('only accepts a currency that looks like a code', () => {
    expect(parseBankReading({ ...good, currency: 'egp' }).currency).toBe('EGP');
    for (const currency of ['E£', 'pounds', 'EGP pounds', '']) {
      expect(parseBankReading({ ...good, currency }).currency).toBeNull();
    }
  });

  it('keeps the fields it could read when others are junk', () => {
    const reading = parseBankReading({ amount: 450, direction: 'out', merchant: '   ' });
    expect(reading.amountMinor).toBe(45_000);
    expect(reading.direction).toBe('out');
    expect(reading.merchant).toBeNull();
  });

  it('refuses only a reply that is not an object', () => {
    for (const raw of [null, 'a sentence', 42]) {
      expect(() => parseBankReading(raw)).toThrow(BankSmsError);
    }
    // An empty object is a legitimate "this was not a transaction".
    expect(parseBankReading({})).toEqual(EMPTY_BANK_READING);
  });
});

/**
 * An amount and a direction, or there is nothing to offer. A message with a
 * total and no direction is a number with no meaning.
 */
describe('deciding whether to offer it at all', () => {
  it('needs both an amount and a direction', () => {
    expect(isUsableReading({ ...EMPTY_BANK_READING, amountMinor: 100, direction: 'out' })).toBe(true);
    expect(isUsableReading({ ...EMPTY_BANK_READING, amountMinor: 100 })).toBe(false);
    expect(isUsableReading({ ...EMPTY_BANK_READING, direction: 'out' })).toBe(false);
    expect(isUsableReading(EMPTY_BANK_READING)).toBe(false);
  });

  it('does not need a merchant or a date', () => {
    // A balance alert with no shop named is still a real transaction.
    expect(
      isUsableReading({ ...EMPTY_BANK_READING, amountMinor: 100, direction: 'in' })
    ).toBe(true);
  });
});

/**
 * A bank writes "card ending 0042", which means nothing to this app on its own.
 * The user's own account names are offered to the model and their guidance is
 * where the mapping lives — this is the half that resolves the answer back.
 */
describe('matching an account the user actually has', () => {
  const accounts = [
    { id: 'a1', name: 'Kenana' },
    { id: 'a2', name: 'Bank' },
  ];

  it('matches regardless of case and spacing', () => {
    expect(matchAccount('kenana', accounts)?.id).toBe('a1');
    expect(matchAccount('  Kenana ', accounts)?.id).toBe('a1');
  });

  it('never invents one', () => {
    // Filing against the default and letting the user move it is far better
    // than an account this ledger has never heard of.
    expect(matchAccount('Visa', accounts)).toBeNull();
    expect(matchAccount(null, accounts)).toBeNull();
    expect(matchAccount('Kenana', [])).toBeNull();
  });
});

describe('what a note keeps', () => {
  /**
   * THE MESSAGE ALWAYS SURVIVES. A failed reading used to produce an empty
   * note: the app had the bank's own words, showed them in the grey row, and
   * threw them away at the one moment they became permanent.
   */
  it('keeps the message when there was no reading at all', () => {
    expect(captureNote({ merchant: null, body: 'Purchase of EGP 450' })).toBe(
      'Purchase of EGP 450'
    );
  });

  it('leads with the merchant and keeps the message under it', () => {
    expect(captureNote({ merchant: 'CARREFOUR', body: 'Purchase of EGP 450 at CARREFOUR' })).toBe(
      'CARREFOUR\n\nPurchase of EGP 450 at CARREFOUR'
    );
  });

  /** A one-line alert whose merchant IS the message must not print twice. */
  it('does not repeat itself', () => {
    expect(captureNote({ merchant: 'CARREFOUR', body: 'CARREFOUR' })).toBe('CARREFOUR');
  });
});

describe('cash out of a machine', () => {
  /**
   * A withdrawal is a TRANSFER. Filed as an expense the money is counted twice
   * — once at the machine and again at the shop — so the month reads high and
   * the cash account never fills.
   */
  it('is read from an explicit true and nothing else', () => {
    const base = { amount: 500, currency: 'EGP', direction: 'out' };
    expect(parseBankReading({ ...base, withdrawal: true }).withdrawal).toBe(true);
    for (const answer of ['true', 1, 'yes', null, undefined]) {
      expect(parseBankReading({ ...base, withdrawal: answer }).withdrawal).toBe(false);
    }
  });

  it('asks the model for it in terms of what the money DID', () => {
    // "Cash moved into a pocket has not been spent yet" is the whole rule; a
    // prompt naming only "ATM" misses a counter withdrawal and a cash advance.
    expect(buildBankPrompt('x')).toMatch(/has not been spent yet/);
  });
});

describe('the prompt', () => {
  it('quotes the message rather than describing it', () => {
    const prompt = buildBankPrompt('Purchase of EGP 450 at CARREFOUR');
    expect(prompt).toContain('Purchase of EGP 450 at CARREFOUR');
  });

  it('says to read the direction from the words', () => {
    expect(buildBankPrompt('x')).toMatch(/Read the WORDS/);
  });

  /**
   * The model cannot know which account "card ending 0042" is. Offering the
   * user's own names is what makes their guidance ("0042 is Kenana") resolvable.
   */
  /**
   * The receipt reader has offered these from the start. Asking for nothing is
   * why every bank record arrived Uncategorised — which read as the model
   * declining to guess and was the app never putting the question.
   */
  it('offers the user\'s own categories, and asks for a guess', () => {
    const prompt = buildBankPrompt('x', [], '', ['Groceries', 'Transport']);
    expect(prompt).toContain('Groceries, Transport');
    expect(prompt).toMatch(/Guess from the merchant/);
  });

  it('offers the user\'s own accounts to choose from', () => {
    expect(buildBankPrompt('x', ['Kenana', 'Bank'])).toContain('Kenana, Bank');
    expect(buildBankPrompt('x', [])).toContain('none');
  });

  it('adds the user\'s own rules without displacing the contract', () => {
    const prompt = buildBankPrompt('x', [], 'the card ending 0042 is Kenana');
    expect(prompt).toContain('the card ending 0042 is Kenana');
    // The field rules are still there — the user's half is an ADDITION, never a
    // replacement, or an empty box would send a prompt with no contract in it.
    expect(prompt).toContain('Read the WORDS');
    expect(prompt).toContain('Return only what the message actually states');
  });

  /**
   * THEIR RULES COME LAST, so a specific instruction can qualify a general one.
   * Put first, "instalment messages are not purchases" argues with a field rule
   * the model has not read yet.
   */
  it('puts their rules after the field rules', () => {
    const prompt = buildBankPrompt('x', [], 'MINE');
    expect(prompt.indexOf('MINE')).toBeGreaterThan(prompt.indexOf('Read the WORDS'));
  });

  /**
   * THE EMPTY BOX IS THE NORMAL STATE. Almost nobody writes rules, so the prompt
   * has to be complete without them — and must not carry an empty heading
   * announcing rules that are not there.
   */
  it('is complete, and says nothing about rules, when there are none', () => {
    for (const guidance of ['', '   ']) {
      const prompt = buildBankPrompt('x', [], guidance);
      expect(prompt).toContain('Read the WORDS');
      expect(prompt).not.toContain('own rules');
    }
  });

  it('says to ignore the things that are not transactions', () => {
    // Balance alerts and OTPs vastly outnumber transactions in a bank's SMS
    // traffic, and each one read as a purchase is a junk record.
    expect(buildBankPrompt('x')).toMatch(/OTPs/);
  });
});

describe('earlier records in the prompt', () => {
  const past: PastRecord[] = [
    {
      id: 'a',
      note: 'CREME\n\nPurchase of EGP 85.00 at CREME, card 4821. Balance 9,120.50',
      occurredAt: 1,
      kind: 'expense',
      category: 'Coffee',
      account: 'Bank',
    },
    {
      id: 'b',
      note: 'CREME\n\nPurchase of EGP 60.00 at CREME, card 4821',
      occurredAt: 2,
      kind: 'expense',
      category: 'Coffee',
      account: 'Bank',
    },
  ];
  const body = 'Purchase of EGP 45.00 at PAYMOB-*CREME, card 4821';

  /**
   * OFF MEANS EXACTLY WHAT IT WAS. With the setting off, or nothing similar,
   * the prompt is byte-for-byte the one the model was always sent.
   */
  it('changes nothing when there are no past records', () => {
    expect(buildBankPrompt(body, ['Bank'], 'rule', ['Coffee'], [])).toBe(
      buildBankPrompt(body, ['Bank'], 'rule', ['Coffee'])
    );
    expect(buildBankPrompt(body)).not.toMatch(/Past records/);
  });

  it('lists them after the accounts and categories, before the message', () => {
    const prompt = buildBankPrompt(body, ['Bank'], '', ['Coffee'], past);
    const at = prompt.indexOf('Past records:');
    expect(at).toBeGreaterThan(prompt.indexOf('The categories to choose from'));
    expect(at).toBeLessThan(prompt.indexOf('The message:'));
    expect(prompt.endsWith(`The message:\n${body}`)).toBe(true);
    expect(prompt).toContain('[1] filed as expense › Coffee, account Bank: CREME ⏎  ⏎ Purchase');
    expect(prompt).toContain('[2] filed as expense › Coffee, account Bank');
  });

  /** The other transactions' figures never leave the phone; the shared card tail does. */
  it('sends no figure from another transaction', () => {
    const prompt = buildBankPrompt(body, [], '', [], past);
    expect(prompt).not.toMatch(/85|9,120|120\.50|60\.00/);
    // "00" and "4821" are in the new message too, so they are being sent anyway.
    expect(prompt).toContain('EGP #.00 at CREME, card 4821. Balance #,#.#');
  });

  it('asks for the numbers of the ones naming the same counterparty', () => {
    expect(BANK_RESPONSE_SCHEMA.properties.similar_to).toEqual({
      type: 'array',
      items: { type: 'integer' },
    });
  });
});

describe('which past records the model cited', () => {
  const base = { amount: 45, direction: 'out' };

  it('keeps whole numbers naming a record that was shown', () => {
    expect(parseBankReading({ ...base, similar_to: [1, 3] }, 'EGP', 5).similarTo).toEqual([1, 3]);
  });

  it('drops numbers out of range, repeats, fractions and non-numbers', () => {
    expect(
      parseBankReading({ ...base, similar_to: [0, 6, 2, 2, 1.5, '3', null, -1, 4] }, 'EGP', 5)
        .similarTo
    ).toEqual([2, 4]);
  });

  /** A number when nothing was shown points at nothing. */
  it('keeps nothing when no past records were shown', () => {
    expect(parseBankReading({ ...base, similar_to: [1, 2] }).similarTo).toEqual([]);
  });

  /** A hint on top of a reading: junk here must not cost the amount. */
  it('never throws over it', () => {
    for (const similar_to of ['1,2', { 1: true }, null, undefined, 7]) {
      const reading = parseBankReading({ ...base, similar_to }, 'EGP', 5);
      expect(reading.similarTo).toEqual([]);
      expect(reading.amountMinor).toBe(4500);
    }
  });
});

describe('a note that says it has been seen before', () => {
  const capture = { merchant: 'AHMED M*** S***', body: 'Instant transfer to AHMED M*** S***' };

  it('names the earlier records under the merchant, with the person\'s own label', () => {
    expect(captureNote(capture, { count: 4, label: 'Mum' })).toBe(
      'AHMED M*** S***\nLike 4 earlier records: Mum\n\nInstant transfer to AHMED M*** S***'
    );
  });

  it('leaves the label off when it would only repeat the merchant', () => {
    expect(captureNote({ merchant: 'CREME', body: 'Paid at CREME' }, { count: 2, label: 'creme' })).toBe(
      'CREME\nLike 2 earlier records\n\nPaid at CREME'
    );
    expect(captureNote({ merchant: 'CREME', body: 'Paid at CREME' }, { count: 2, label: null })).toBe(
      'CREME\nLike 2 earlier records\n\nPaid at CREME'
    );
  });

  /** The bank's own words still survive whole beneath it. */
  it('still keeps the whole message', () => {
    expect(captureNote(capture, { count: 2, label: 'Mum' }).endsWith(`\n\n${capture.body}`)).toBe(
      true
    );
  });

  /**
   * Never INSTEAD of a merchant line. The first line is the label people read
   * and rename, and the next message's hint is read back off it.
   */
  it('adds nothing when there is no merchant to put it under', () => {
    expect(captureNote({ merchant: null, body: 'Debit 450' }, { count: 3, label: 'Mum' })).toBe(
      'Debit 450'
    );
  });
});
