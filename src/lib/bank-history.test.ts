/**
 * Finding the earlier records a bank message looks like.
 *
 * Every message, name, number and handle here is INVENTED. Retrieval only has
 * to put the right records in front of the model; deciding they are the same
 * counterparty is the model's job, which is why the look-alike traps below
 * assert that the trap IS retrieved alongside the real thing rather than that
 * it is filtered out.
 */

import {
  buildHistoryIndex,
  citedRecords,
  features,
  historyLabel,
  maskDigits,
  MIN_SIMILAR,
  pastRecordsPrompt,
  similarRecords,
  type PastRecord,
} from './bank-history';

let seq = 0;
const record = (note: string, over: Partial<PastRecord> = {}): PastRecord => ({
  id: `t${(seq += 1)}`,
  note,
  occurredAt: Date.UTC(2026, 9, 1) + seq * 60_000,
  kind: 'expense',
  category: null,
  account: 'Bank',
  ...over,
});

const LATER = Date.UTC(2027, 0, 1);

describe('what a message is made of', () => {
  it('turns words into padded character trigrams', () => {
    expect([...features('Creme').keys()]).toEqual([' cr', 'cre', 'rem', 'eme', 'me ']);
  });

  it('counts a repeated trigram', () => {
    expect(features('aa aa').get(' aa')).toBe(2);
  });

  /**
   * DIGITS ARE KEPT, AND KEPT WHOLE. A wallet names the counterparty by phone
   * number; dropping numbers broke exactly those, and breaking a number into
   * trigrams would make two numbers sharing a prefix look alike.
   */
  it('keeps a number as one whole token', () => {
    const f = features('sent to 01012345678 at 12:30, 250.00');
    expect(f.get('01012345678')).toBe(1);
    expect(f.get('250.00')).toBe(1);
    expect(f.has('010')).toBe(false);
  });

  it('keeps Arabic-Indic digits whole too', () => {
    expect(features('رقم ٠١٠١٢٣٤٥٦٧٨').get('٠١٠١٢٣٤٥٦٧٨')).toBe(1);
  });

  it('reads Arabic as trigrams like any other script', () => {
    expect(features('جنيه').has(' جن')).toBe(true);
  });

  it('keeps the stars of a masked name, so the mask pattern counts', () => {
    const f = features('AHMED M*** S***');
    expect(f.has('m**')).toBe(true);
    expect(f.has('s**')).toBe(true);
  });

  it('counts an emoji as one letter', () => {
    expect([...features('a😀').keys()]).toEqual([' a😀', 'a😀 ']);
  });

  it('drops the isolation marks Android wraps names in', () => {
    expect([...features('⁨CREME⁩').keys()]).toEqual([...features('CREME').keys()]);
  });

  it('splits on punctuation and trims full stops', () => {
    expect(features('ref:123/456 (CREME).').get('123')).toBe(1);
    expect(features('ref:123/456 (CREME).').has('me ')).toBe(true);
    expect(features('...')).toEqual(new Map());
  });
});

describe('finding look-alikes', () => {
  /**
   * A PROCESSOR PREFIX IS THE SAME SHOP. "PAYMOB-*CREME" has to find the
   * plain "CREME" records, which is the whole reason for trigrams over words.
   */
  it('finds the same shop behind a payment processor prefix', () => {
    const creme = [
      record('CREME\n\nPurchase of EGP 85.00 at CREME on card 4821', { category: 'Coffee' }),
      record('CREME\n\nPurchase of EGP 60.00 at CREME on card 4821', { category: 'Coffee' }),
    ];
    const others = [
      record('SPINNEYS\n\nPurchase of EGP 900.00 at SPINNEYS on card 4821'),
      record('Rent for October'),
      record('UBER TRIP\n\nPurchase of EGP 120.00 at UBER TRIP on card 4821'),
    ];
    const index = buildHistoryIndex([...others, ...creme]);

    const found = similarRecords(index, 'Purchase of EGP 45.00 at PAYMOB-*CREME on card 4821', LATER, 2);

    expect(found.map((r) => r.id).sort()).toEqual(creme.map((r) => r.id).sort());
  });

  it('finds a person paid by phone number in a wallet', () => {
    const mine = [
      record('تم تحويل 200 جنيه إلى رقم 01012345678 بنجاح', { category: 'Groceries' }),
      record('تم تحويل 350 جنيه إلى رقم 01012345678 بنجاح', { category: 'Groceries' }),
    ];
    const trap = record('تم تحويل 90 جنيه إلى رقم 01012345679 بنجاح', { category: 'Taxi' });
    const index = buildHistoryIndex([trap, ...mine, record('Coffee with Sara')]);

    const found = similarRecords(index, 'تم تحويل 500 جنيه إلى رقم 01012345678 بنجاح', LATER);

    // The two sharing the number rank above the one a digit off. The trap is
    // still OFFERED — telling them apart is the model's job, not retrieval's.
    expect(found.slice(0, 2).map((r) => r.id).sort()).toEqual(mine.map((r) => r.id).sort());
    expect(found.map((r) => r.id)).toContain(trap.id);
  });

  it('finds a masked name among other people', () => {
    const body = (name: string) => `Instant transfer of 300 EGP from account xxx4410 to ${name}`;
    const same = record(`Mum\n\n${body('AHMED M*** S*** A****')}`, { category: 'Family' });
    const index = buildHistoryIndex([
      record(`${body('SARA K*** M****')}`),
      same,
      record('Lunch'),
    ]);

    expect(similarRecords(index, body('AHMED M*** S*** A****'), LATER)[0].id).toBe(same.id);
  });

  /**
   * ONLY THE PAST. A message read late must not be steered by what was filed
   * after it arrived — least of all the record somebody typed in by hand for
   * this very payment.
   */
  it('never offers a record dated at or after the message', () => {
    const before = record('CREME\n\nPurchase at CREME', { occurredAt: 1_000 });
    const atSame = record('CREME\n\nPurchase at CREME', { occurredAt: 2_000 });
    const after = record('CREME\n\nPurchase at CREME', { occurredAt: 3_000 });
    const index = buildHistoryIndex([before, atSame, after]);

    expect(similarRecords(index, 'Purchase at CREME', 2_000).map((r) => r.id)).toEqual([before.id]);
  });

  it('offers at most five, best first, the newest winning a tie', () => {
    const copies = Array.from({ length: 8 }, (_, i) =>
      record('CREME\n\nPurchase at CREME', { occurredAt: 1_000 + i })
    );
    const found = similarRecords(buildHistoryIndex(copies), 'Purchase at CREME', LATER);

    expect(found).toHaveLength(5);
    expect(found.map((r) => r.occurredAt)).toEqual([1007, 1006, 1005, 1004, 1003]);
  });

  it('offers nothing that shares nothing', () => {
    const index = buildHistoryIndex([record('CREME'), record('SPINNEYS')]);
    expect(similarRecords(index, '12345', LATER)).toEqual([]);
  });

  it('copes with an empty ledger and an empty message', () => {
    expect(similarRecords(buildHistoryIndex([]), 'Purchase at CREME', LATER)).toEqual([]);
    expect(similarRecords(buildHistoryIndex([record('CREME')]), '', LATER)).toEqual([]);
  });

  /**
   * Built once per catch-up over up to 2000 notes, synchronously. This is the
   * budget that says it stays cheap; the number it prints is the one quoted
   * in the change that added it.
   */
  it('indexes a year of notes quickly', () => {
    const shops = ['CREME', 'SPINNEYS', 'UBER TRIP', 'VODAFONE', 'CARREFOUR', 'TALABAT'];
    const notes = Array.from({ length: 2000 }, (_, i) =>
      record(
        `${shops[i % shops.length]}\n\nPurchase of EGP ${(i * 7.31).toFixed(2)} at ` +
          `${shops[i % shops.length]} on card 4821 on ${(i % 28) + 1}/11/2026. ` +
          `Available balance EGP ${(50_000 - i * 3.17).toFixed(2)}. Ref ${100_000_000 + i * 7919}`
      )
    );
    const started = performance.now();
    const index = buildHistoryIndex(notes);
    const built = performance.now();
    for (let i = 0; i < 10; i += 1) similarRecords(index, notes[i].note, LATER);
    const looked = performance.now();

    console.log(
      `[bank-history] indexed 2000 notes in ${(built - started).toFixed(1)}ms; ` +
        `10 lookups in ${(looked - built).toFixed(1)}ms`
    );
    expect(looked - started).toBeLessThan(1_000);
  });
});

describe('what leaves the phone', () => {
  /**
   * A past note's balance, amount and reference belong to ANOTHER transaction
   * and have no business being sent. A number the new message carries too is
   * being sent anyway, and is what identifies the counterparty.
   */
  it('masks every number the new message does not carry', () => {
    expect(
      maskDigits(
        'Sent EGP 300 to 01012345678. Balance 12,450.75. Ref 998877',
        'Sent EGP 120 to 01012345678. Balance 9,150.20. Ref 112233'
      )
    ).toBe('Sent EGP # to 01012345678. Balance #,#.#. Ref #');
  });

  it('keeps a card tail the new message also names', () => {
    expect(maskDigits('card 4821 charged 99', 'card 4821 charged 45')).toBe('card 4821 charged #');
  });

  it('matches whole runs, not parts of them', () => {
    // "123" is in the new message, but "1234" is a different number.
    expect(maskDigits('ref 1234', 'ref 123')).toBe('ref #');
  });

  it('masks Arabic-Indic digits too', () => {
    expect(maskDigits('رصيدك ١٢٣٤', 'تم تحويل ٥٠')).toBe('رصيدك #');
  });
});

describe('the prompt section', () => {
  it('is nothing at all when there is nothing to show', () => {
    expect(pastRecordsPrompt([], 'x')).toEqual([]);
  });

  it('numbers each record with how it was filed, one line each', () => {
    const lines = pastRecordsPrompt(
      [
        record('Mum\n\nSent 300 to 01012345678', { category: 'Family', account: 'Wallet' }),
        record('Cash out\n\nATM withdrawal 2000', { kind: 'transfer', account: 'Bank' }),
      ],
      'Sent 50 to 01012345678'
    );

    expect(lines).toContain(
      '[1] filed as expense › Family, account Wallet: Mum ⏎  ⏎ Sent # to 01012345678'
    );
    expect(lines).toContain(
      '[2] filed as transfer › no category, account Bank: Cash out ⏎  ⏎ ATM withdrawal #'
    );
  });

  it('carries the rules the model was tested with', () => {
    const text = pastRecordsPrompt([record('CREME')], 'x').join('\n');
    expect(text).toMatch(/most are NOT about the same counterparty/);
    expect(text).toMatch(/"PAYMOB-\*CREME" and "CREME" are the same shop/);
    expect(text).toMatch(/TWO OR MORE past records/);
    expect(text).toMatch(/Never take amount, direction or currency from a past record/);
  });

  it('cuts a very long note', () => {
    const [line] = pastRecordsPrompt([record('a'.repeat(2000))], 'x').filter((l) =>
      l.startsWith('[1]')
    );
    expect(line.length).toBeLessThan(600);
    expect(line.endsWith('…')).toBe(true);
  });
});

describe('what the model cited', () => {
  const past = [record('a'), record('b'), record('c')];

  it('needs two before it counts', () => {
    expect(MIN_SIMILAR).toBe(2);
    expect(citedRecords(past, [2])).toEqual([]);
    expect(citedRecords(past, [])).toEqual([]);
    expect(citedRecords(past, [1, 3])).toEqual([past[0], past[2]]);
  });

  it('ignores a number that points at nothing', () => {
    expect(citedRecords(past, [3, 9])).toEqual([]);
  });
});

describe('what the person calls the counterparty', () => {
  it('is the first line above the message — the line people rename', () => {
    expect(historyLabel('Mum\n\nInstant transfer to AHMED M*** S***', 'Family')).toBe('Mum');
  });

  it('skips the earlier-records line under it', () => {
    expect(historyLabel('CREME\nLike 3 earlier records\n\nPurchase at CREME', 'Coffee')).toBe(
      'CREME'
    );
  });

  it('falls back to the category when the note is only the message', () => {
    expect(historyLabel('Purchase of EGP 450 at CARREFOUR', 'Groceries')).toBe('Groceries');
    expect(historyLabel(`${'x'.repeat(80)}\n\nbody`, 'Groceries')).toBe('Groceries');
  });

  it('is nothing when there is nothing to say', () => {
    expect(historyLabel(null, null)).toBeNull();
    expect(historyLabel('just a message', '  ')).toBeNull();
  });
});
