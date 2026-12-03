/**
 * Finding the earlier records a new bank message LOOKS like.
 *
 * WHY THIS EXISTS. An instant transfer names a masked person — "AHMED M***
 * S*** A****" — and a wallet names a phone number, and neither gives a model
 * anything to guess a category from. But people pay the same people and the
 * same shops over and over, and file them the same way every time. Every record
 * saved from a bank message keeps the message in its note, so the NOTES are the
 * memory and the record's CURRENT category and account are the truth (they
 * already include every correction made since).
 *
 * THIS FILE ONLY RETRIEVES. Text similarity cannot tell "J SMITH" from
 * "J SMYTH", and it must not try: deciding that two messages name the same
 * counterparty is the model's job, done with the prompt section built here, and
 * deciding what a pattern of past filings means is the model's job too. There
 * is deliberately NO merchant-substring check in JavaScript — a processor
 * prefix ("PAYMOB-*CREME") or a terminal code does not make a different shop,
 * and any rule written here to say so would be the first per-bank template.
 *
 * THE FEATURES. Lower-cased words become character 3-grams of " word ", which
 * is what lets "PAYMOB-*CREME" find "CREME" and works the same for Arabic,
 * English and masked names. A token that is only digits and separators is kept
 * WHOLE: wallets identify counterparties by phone number, and dropping digits
 * took retrieval on those from 12 of 12 to 3 of 13. Scored by TF-IDF cosine.
 *
 * Pure. No database, no network — the corpus is handed in.
 */

import type { LedgerSide } from '../db/repo/predicates';

/** How many look-alikes are offered to the model. */
export const HISTORY_K = 5;

/**
 * How many cited records make a habit. ONE is not: a single earlier payment to
 * somebody says nothing about how they are always filed. The prompt says the
 * same thing to the model, and the app only stores a link at this count.
 */
export const MIN_SIMILAR = 2;

/** A past note is offered whole up to this; longer ones are cut. */
const EXCERPT_MAX = 500;

/** One earlier record, as the retrieval sees it. */
export type PastRecord = {
  id: string;
  note: string;
  /** Epoch ms. */
  occurredAt: number;
  /** Through `ledgerSide`, never from the sign of the amount. */
  kind: LedgerSide;
  category: string | null;
  account: string;
};

/** First-strong-isolate and pop-isolate: Android wraps names in them. */
const BIDI = /[⁨⁩]/g;
const SPLIT = /[\s،,:;/()[\]|]+/u;
const NUMBER = /^[\p{Nd}.,]+$/u;
const ASTRAL = /[\uD800-\uDBFF]/;

/** A text's features and how often each occurs. */
export function features(text: string): Map<string, number> {
  const out = new Map<string, number>();
  const add = (feature: string) => out.set(feature, (out.get(feature) ?? 0) + 1);

  for (const raw of text.replace(BIDI, '').toLowerCase().split(SPLIT)) {
    const word = raw.replace(/^\.+|\.+$/g, '');
    if (word === '') continue;
    if (NUMBER.test(word)) {
      add(word);
      continue;
    }
    const padded = ` ${word} `;
    if (!ASTRAL.test(padded)) {
      for (let i = 0; i + 3 <= padded.length; i += 1) add(padded.slice(i, i + 3));
      continue;
    }
    // By code point, so an astral character is one letter, not two halves.
    const chars = Array.from(padded);
    for (let i = 0; i + 3 <= chars.length; i += 1) add(chars.slice(i, i + 3).join(''));
  }
  return out;
}

export type HistoryIndex = {
  records: PastRecord[];
  /**
   * Feature -> the documents holding it and its normalised weight in each, as
   * two parallel arrays. Plain arrays of numbers rather than an object per
   * entry: this is built over a year of notes on every catch-up. Document
   * frequency is the length of a list, so it needs no table of its own.
   */
  postings: Map<string, { docs: number[]; weights: number[] }>;
  n: number;
};

/** idf = ln((N+1)/(df+1)) + 1 — never zero, so a feature in every note still counts a little. */
const idf = (n: number, df: number) => Math.log((n + 1) / (df + 1)) + 1;

/** A message's TF-IDF vector, L2-normalised, against an index's corpus. */
function weigh(index: HistoryIndex, counts: Map<string, number>): Map<string, number> {
  const vector = new Map<string, number>();
  let norm = 0;
  for (const [feature, count] of counts) {
    const w = count * idf(index.n, index.postings.get(feature)?.docs.length ?? 0);
    vector.set(feature, w);
    norm += w * w;
  }
  const z = Math.sqrt(norm) || 1;
  for (const [feature, w] of vector) vector.set(feature, w / z);
  return vector;
}

/**
 * Index a corpus ONCE, for a whole batch of messages.
 *
 * Inverted, so scoring a message touches only the documents sharing one of its
 * features rather than every document in the ledger.
 */
export function buildHistoryIndex(records: PastRecord[]): HistoryIndex {
  const n = records.length;
  const postings: HistoryIndex['postings'] = new Map();

  // Raw counts first: once every document is in, each list's length is its df.
  records.forEach((record, doc) => {
    for (const [feature, count] of features(record.note)) {
      let list = postings.get(feature);
      if (!list) postings.set(feature, (list = { docs: [], weights: [] }));
      list.docs.push(doc);
      list.weights.push(count);
    }
  });

  // Then counts become TF-IDF weights, and each document is scaled to unit length.
  const norms = new Float64Array(n);
  for (const list of postings.values()) {
    const scale = idf(n, list.docs.length);
    for (let j = 0; j < list.docs.length; j += 1) {
      const w = list.weights[j] * scale;
      list.weights[j] = w;
      norms[list.docs[j]] += w * w;
    }
  }
  for (const list of postings.values()) {
    for (let j = 0; j < list.docs.length; j += 1) {
      list.weights[j] /= Math.sqrt(norms[list.docs[j]]) || 1;
    }
  }

  return { records, postings, n };
}

/**
 * The `k` earlier records most like `body`, best first.
 *
 * ONLY RECORDS DATED BEFORE THE MESSAGE: a message read late must not be
 * steered by what was filed after it arrived — least of all by the record
 * somebody already typed in by hand for this very payment.
 *
 * Ties go to the more recent record, which is the filing most likely to
 * reflect how the person files things now.
 */
export function similarRecords(
  index: HistoryIndex,
  body: string,
  before: number,
  k = HISTORY_K
): PastRecord[] {
  if (index.n === 0) return [];
  const scores = new Float64Array(index.n);
  for (const [feature, q] of weigh(index, features(body))) {
    const list = index.postings.get(feature);
    if (!list) continue;
    for (let j = 0; j < list.docs.length; j += 1) scores[list.docs[j]] += q * list.weights[j];
  }

  const ranked: number[] = [];
  for (let doc = 0; doc < index.n; doc += 1) {
    if (scores[doc] > 0 && index.records[doc].occurredAt < before) ranked.push(doc);
  }
  return ranked
    .sort(
      (a, b) => scores[b] - scores[a] || index.records[b].occurredAt - index.records[a].occurredAt
    )
    .slice(0, k)
    .map((doc) => index.records[doc]);
}

/**
 * Hide every number an earlier message carried, unless the new one carries it.
 *
 * A past note holds a balance, an amount and a reference number that belong to
 * a DIFFERENT transaction, and none of them has any business leaving the phone.
 * A digit run that also appears in the new message is being sent anyway — a
 * phone number, a card's last four — and it is exactly what identifies the
 * counterparty, so that one stays.
 */
export function maskDigits(excerpt: string, current: string): string {
  const shared = new Set(current.match(/\p{Nd}+/gu) ?? []);
  return excerpt.replace(/\p{Nd}+/gu, (run) => (shared.has(run) ? run : '#'));
}

/**
 * The prompt section, or nothing at all when there is nothing to show.
 *
 * The wording was tested against the real model before it was written here:
 * on real messages it filed every case with two or more matching records right
 * and none wrong, and it refused the look-alikes (a name one letter off, a
 * phone number one digit off) it was built to refuse. Change it and that
 * evidence no longer applies.
 */
export function pastRecordsPrompt(past: PastRecord[], body: string): string[] {
  if (past.length === 0) return [];
  return [
    'Past records: earlier messages from my ledger that LOOK like this one, with how I filed each.',
    'They were found by text similarity, so most are NOT about the same counterparty.',
    '- A past record counts only if it names the SAME counterparty (the same shop or the same person)',
    '  as this message. A payment processor prefix or a branch/terminal code does not make it different',
    '  (e.g. "PAYMOB-*CREME" and "CREME" are the same shop). A similar-looking name with different',
    '  letters, a different masked pattern, or a different phone number or handle IS a different counterparty.',
    '  Messages that name no counterparty at all match nothing.',
    '- similar_to: the numbers of the past records with the same counterparty. Empty if none.',
    '- Only when TWO OR MORE past records share the counterparty, let how I filed them guide category',
    '  (and account, if the message and my rules do not settle it). Decide what the pattern means: if I',
    '  filed them consistently, follow it over your own guess; if they disagree, use them only if one',
    '  choice clearly dominates, otherwise return null for category.',
    '- Fewer than two: ignore the past records completely.',
    '- Never take amount, direction or currency from a past record.',
    '',
    ...past.map((record, i) => {
      const trimmed = record.note.trim();
      const text = maskDigits(
        trimmed.length > EXCERPT_MAX ? `${trimmed.slice(0, EXCERPT_MAX)}…` : trimmed,
        body
      ).replace(/\r?\n/g, ' ⏎ ');
      return `[${i + 1}] filed as ${record.kind} › ${record.category ?? 'no category'}, account ${record.account}: ${text}`;
    }),
  ];
}

/**
 * The records the model cited, or nothing when it cited fewer than two.
 *
 * `similarTo` has already been range-checked against what was shown; this only
 * turns numbers back into records and applies the threshold.
 */
export function citedRecords(past: PastRecord[], similarTo: number[]): PastRecord[] {
  const cited = similarTo.map((n) => past[n - 1]).filter((r): r is PastRecord => !!r);
  return cited.length >= MIN_SIMILAR ? cited : [];
}

/**
 * What the person calls the counterparty, read off one of those records.
 *
 * The first line of a note made from a bank message is the merchant, and it is
 * the line people rename — "AHMED M*** S***" becomes "Mum" — so it is the
 * best label there is. But only when it IS a heading, with the rest of the note
 * below a blank line; a note that is just the message has no label in it, and
 * the category's name says more than the first forty characters of an SMS.
 */
export function historyLabel(note: string | null, category: string | null): string | null {
  const text = (note ?? '').trim();
  const gap = text.indexOf('\n\n');
  if (gap > 0) {
    const first = text.slice(0, gap).split('\n')[0].trim();
    if (first !== '' && first.length <= 40) return first;
  }
  const name = category?.trim();
  return name ? name : null;
}
