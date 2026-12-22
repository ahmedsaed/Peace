import DateTimePicker from '@react-native-community/datetimepicker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AttachmentBar } from '@/components/attachments';
import { AttachmentViewer } from '@/components/attachment-viewer';
import { Icon } from '@/components/icon';
import { InlineCamera, type CapturedPhoto } from '@/components/inline-camera';
import { TagChips, TagSheet } from '@/components/tag-sheet';
import { Keypad, type KeyPress } from '@/components/keypad';
import {
  attachFromCamera,
  attachFromFiles,
  attachPhoto,
  attachmentAsBase64,
  stagedFromRows,
  sweepOrphans,
  type PickOutcome,
  type StagedAttachment,
} from '@/db/attachments';
import { listAttachments, syncAttachments } from '@/db/repo/attachments';
import { getCapture, markSaved } from '@/db/repo/bank-captures';
import { draftForCapture } from '@/db/repo/capture-records';
import { AttachmentError } from '@/lib/attachment';
import { GeminiError, readReceipt, readVoice, type VoiceClip } from '@/lib/gemini';
import { isEmptyReading, matchCategory, receiptNote } from '@/lib/receipt';
import { getGeminiKey } from '@/lib/secrets';
import { PickerSheet, type PickerOption } from '@/components/picker-sheet';
import { db } from '@/db/client';
import { listAccountsWithBalance } from '@/db/repo/accounts';
import { InvariantError, listCategoryTree } from '@/db/repo/categories';
import {
  ensureTag,
  listTags,
  setRecordTags,
  tagsForRecord,
} from '@/db/repo/tags';
import { describeRepeat, RepeatSheet, type Repeat } from '@/components/repeat-sheet';
import { createRule, getRule, markHandled } from '@/db/repo/recurring';
import { toYmd } from '@/lib/recurrence';
import {
  createRecord,
  createTransfer,
  getRecord,
  updateRecord,
  updateTransfer,
} from '@/db/repo/transactions';
import {
  backspace,
  calcFromMinor,
  committedMinor,
  equals,
  initialCalc,
  inputDigit,
  inputDot,
  inputOp,
} from '@/lib/calculator';
import { ageInDays, fetchRate, formatRateDate, RateError } from '@/lib/fx';
import { byDensity, fittedNoteBlock, useDensity } from '@/lib/layout';
import { convertMinor, groupDigits } from '@/lib/money';
import { formatDayLabel, formatTimeLabel, weekStart } from '@/lib/period';
import { flowKeyFace, flowKeySpoken, nextAction, type Sheet } from '@/lib/record-flow';
import { accountBalance } from '@/db/repo/adjust';
import { createCardPurchase } from '@/db/repo/card';
import { CURRENCIES } from '@/lib/currencies';
import { matchAccount } from '@/lib/bank-sms';
import { isEmptyVoiceReading, spokenNote } from '@/lib/voice';
import { VoicePanel } from '@/components/voice-panel';
import { useVoiceRecorder, type VoiceProblem } from '@/state/voice';
import { noteWithReading } from '@/lib/note';
import { foreignPurchase } from '@/lib/fees';
import { hasCardProfile, isLiability } from '@/lib/liability';
import { useAi } from '@/state/ai';
import { useSetting } from '@/state/settings';
import { useMoney } from '@/state/money';
import { useTheme } from '@/state/theme';

type RecordType = 'income' | 'expense' | 'transfer';

const TYPES: { value: RecordType; label: string }[] = [
  { value: 'income', label: 'Income' },
  { value: 'expense', label: 'Expense' },
  { value: 'transfer', label: 'Transfer' },
];

export default function RecordScreen() {
  const palette = useTheme();
  const money = useMoney();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {
    id,
    refundOf,
    reverseOf,
    copyOf,
    fromRule,
    dueOn,
    capture,
    voice,
    fromCapture,
    startAs,
    repeat: startRepeating,
  } = useLocalSearchParams<{
    id?: string;
    /**
     * Open a NEW record on this side. Used by the empty states, whose one
     * button has to do what it says: "Log income" landing on Expense would
     * be a button that half-works.
     */
    startAs?: 'expense' | 'income';
    /** `1`: open with the repeat sheet up — "log a repeating record". */
    repeat?: string;
    /**
     * Opened by holding the + button: photograph a receipt, then read it.
     *
     * A flag rather than a separate screen. The capture, the attach and the
     * read all belong to the screen that owns these fields, so the shortcut
     * arrives HERE and asks for the same two actions the buttons already run.
     */
    capture?: string;
    /**
     * `1`: open listening — the Voice launcher shortcut and widget tile. Same
     * shape as `capture`: a flag that asks this screen for the action its own
     * mic button runs, never a second screen.
     */
    voice?: string;
    /** Reverse this record: same account and category, marked a refund. */
    refundOf?: string;
    /**
     * Undo this TRANSFER: the same amount sent back the other way.
     *
     * The two accounts are swapped rather than picked, which is the whole
     * reason this is an action on the record rather than a fourth type on the
     * form — a reversal chosen by hand can point at the wrong account, and it
     * is money moving, so nothing about the row would look wrong afterwards.
     */
    reverseOf?: string;
    /** Same again, dated today. */
    copyOf?: string;
    /**
     * A recurring rule this record is settling, and the date it was due.
     *
     * The record is written through the ordinary path below — editing the
     * amount before saving is the whole point, because "the rent went up" is
     * the common case. The RULE still has to be told, or the same occurrence
     * comes back due tomorrow and gets entered a second time.
     */
    fromRule?: string;
    dueOn?: string;
    /**
     * A captured bank message this record is settling.
     *
     * Same shape as `fromRule`: the record is written through the ordinary path
     * below — checking the amount before saving is the entire point — and the
     * MESSAGE is told afterwards, so backing out leaves it in the queue.
     */
    fromCapture?: string;
  }>();
  const density = useDensity();

  const accounts = useMemo(() => listAccountsWithBalance(db), []);

  // Load once. `id` does not change while the screen is mounted, and re-reading
  // on every render would fight the edits being made.
  const existing = useMemo(() => (id ? getRecord(db, id) : undefined), [id]);

  /**
   * The record being reversed or copied. NOT `existing` — this is a NEW record
   * that borrows its fields, so nothing here is ever written back to the
   * original.
   *
   * A refund starts from the purchase precisely so it inherits the account and
   * category: choosing them by hand is exactly how a return ends up reducing
   * whichever category happened to be on screen.
   */
  const source = useMemo(
    () =>
      refundOf
        ? getRecord(db, refundOf)
        : reverseOf
          ? getRecord(db, reverseOf)
          : copyOf
            ? getRecord(db, copyOf)
            : undefined,
    [refundOf, reverseOf, copyOf]
  );

  /**
   * REVERSING A TRANSFER SWAPS ITS ENDS, and only a transfer has ends to swap.
   *
   * Guarded on the source actually being one: the id arrives as a URL
   * parameter, and a screen opened with a stale or hand-typed one would
   * otherwise present an ordinary record as a transfer to nowhere.
   */
  const reversalSource = reverseOf && source?.transferPairId ? source : null;

  /**
   * The rule a due row came from.
   *
   * Tapping one of those rows has to arrive at a FILLED form — the amount, the
   * account and the category are the whole reason the rule was written down,
   * and re-typing them is what this feature exists to stop. Editing before
   * saving is the point ("the rent went up"), not re-entering from scratch.
   */
  const rule = useMemo(() => (fromRule ? getRule(db, fromRule) : undefined), [fromRule]);

  /**
   * The bank message being turned into a record, if this screen was opened from
   * one. NOT `capture` — that name is already the camera shortcut's flag.
   */
  const bankMessage = useMemo(
    () => (fromCapture ? getCapture(db, fromCapture) : undefined),
    [fromCapture]
  );
  const defaultAccountId = useSetting('defaultAccountId');
  /**
   * What the message becomes — the SAME draft "Add it" saves without opening
   * this screen (`repo/capture-records.ts`), so the two cannot drift apart.
   * Read once: the fields below are this screen's from here on.
   */
  const [draft] = useState(() =>
    bankMessage ? draftForCapture(db, bankMessage, defaultAccountId) : undefined
  );
  // Refunding a record, editing one that already is, or duplicating one:
  // "refund" is a property of the row, not of how the screen was opened.
  const isRefund = (!!refundOf && !!source) || !!source?.isRefund || !!existing?.isRefund;

  const isEdit = !!existing;
  const editingTransfer = !!existing?.transferPairId;

  const [type, setType] = useState<RecordType>(() => {
    // NEVER `amountMinor < 0` on its own. A refund is the one expense with a
    // positive amount, so the sign alone would present it as Income — and
    // saving from there would write it back as income.
    if (rule) return rule.type;
    // The message SAYS which way the money went. Reading it from a sign is the
    // mistake `ledgerSide` exists to prevent.
    /**
     * CASH OUT IS A TRANSFER, not spending. The money is in a pocket, and it
     * gets spent later one purchase at a time — filed as an expense it is
     * counted twice and the cash account never fills.
     */
    if (draft?.type) return draft.type;
    const from = source ?? existing;
    if (!from) return startAs === 'income' ? 'income' : 'expense';
    if (from.transferPairId) return 'transfer';
    if (from.isRefund) return 'expense';
    return from.amountMinor < 0 ? 'expense' : 'income';
  });

  const geminiModel = useSetting('geminiModel');
  // A key, Use AI, and Receipts — all three, or no reading button, and the
  // photograph shortcut only photographs (`state/ai.ts` decides).
  const ai = useAi();
  const aiEnabled = ai.receipts;
  const voiceGuidance = useSetting('voiceGuidance');
  const receiptGuidance = useSetting('receiptGuidance');

  // A transfer can be opened from either leg; the form always presents it as
  // "from the account that lost money".
  const [accountId, setAccountId] = useState(() => {
    if (rule) return rule.accountId;
    // The card the bank message named, when it named one this ledger has. The
    // currency follows the account, so getting this right is what stops a
    // foreign-card purchase being entered in the home currency.
    if (draft?.accountId) return draft.accountId;
    // THE ENDS SWAP. A reversal sends the money back, so it leaves the account
    // the original arrived in. Inheriting `source.accountId` the way a copy
    // does would repeat the transfer rather than undo it — and the two look
    // identical in the list, so the mistake is invisible after the fact.
    if (reversalSource) return reversalSource.counterAccountId ?? reversalSource.accountId;
    if (source) return source.accountId;
    if (!existing) {
      // The setting is only a preference, never a guarantee: an account can be
      // deleted or archived after being chosen as the default, and a form that
      // opened with no account selected because of a stale id would be a
      // confusing way to discover that. Fall back to the first account.
      const preferred = accounts.find((a) => a.id === defaultAccountId);
      // Never a set-aside account by default — an emergency fund is not where
      // a new purchase lands — unless it is the only account there is.
      return (
        preferred?.id ?? accounts.find((a) => !a.setAside)?.id ?? accounts[0]?.id ?? ''
      );
    }
    if (existing.transferPairId && existing.amountMinor > 0) {
      return existing.counterAccountId ?? existing.accountId;
    }
    return existing.accountId;
  });
  const [toAccountId, setToAccountId] = useState<string | null>(() => {
    // A duplicated transfer has to carry its DESTINATION. Falling through to
    // "whichever account happens to be second" produced a form that looked
    // filled in and pointed somewhere else entirely.
    if (rule) return rule.counterAccountId ?? accounts[1]?.id ?? null;
    // Cash out of a machine lands in cash. Guessed rather than asked for: it is
    // right nearly always, it is one tap to change, and the alternative is a
    // transfer pointing at whichever account happens to be second.
    if (draft?.toAccountId) return draft.toAccountId;
    // The other half of the swap above.
    if (reversalSource) return reversalSource.accountId;
    const from = existing ?? source;
    if (!from) return accounts[1]?.id ?? null;
    if (from.transferPairId && from.amountMinor > 0) return from.accountId;
    return from.counterAccountId ?? accounts[1]?.id ?? null;
  });

  /**
   * Still the transfer this set out to undo?
   *
   * The account pickers stay live — this is the ordinary record screen, and
   * locking two of its fields would be a worse screen for the sake of one
   * claim. So the claim is checked instead: change either end and the row saves
   * as an ordinary transfer, because "reverses that one" would then be false,
   * and a false one is not harmless — it marks the ORIGINAL as undone and takes
   * its Reverse action away while the money sits somewhere else entirely.
   *
   * The AMOUNT is deliberately not checked. Sending part of it back is a real
   * reversal of part, and the sheet reports how much actually went back rather
   * than assuming all of it did.
   */
  const stillReverses =
    !!reversalSource &&
    accountId === (reversalSource.counterAccountId ?? reversalSource.accountId) &&
    toAccountId === reversalSource.accountId;

  const [categoryId, setCategoryId] = useState<string | null>(
    rule?.categoryId ??
      existing?.categoryId ??
      source?.categoryId ??
      // Matched when the message was read, so opening this row is a
      // confirmation rather than a second round of picking.
      draft?.categoryId ??
      null
  );
  // A bank message opens the note with the bank's own words, and with blank
  // lines above them: "what was this for" is the one thing the message cannot
  // say, and it belongs at the top where the list shows it.
  const [note, setNote] = useState(() => {
    if (rule?.note != null) return rule.note;
    if (existing?.note != null) return existing.note;
    if (source?.note != null) return source.note;
    if (!draft) return '';
    return noteWithReading('', draft.note, {
      leaveRoom: density !== 'tight',
    });
  });
  // Dated TODAY for a refund or a copy: the money comes back, or goes out
  // again, on the day it happens — not on the day of the record it came from.
  const [occurredAt, setOccurredAt] = useState<Date>(() => {
    // Dated the day it was DUE. A rent payment settled a week late still
    // belongs to the week it was owed, and every period total groups by day.
    if (dueOn) return new Date(`${dueOn}T12:00:00`);
    /**
     * WHEN THE NOTIFICATION ARRIVED, to the second.
     *
     * Never a date read out of the message. Android stamps the moment it landed
     * and a bank alert lands when the money moves, so the exact answer is
     * already in hand — where "13/08/2026" is a valid date under two
     * conventions and picking the wrong one is unspottable afterwards.
     */
    if (draft) return draft.occurredAt;
    return existing?.occurredAt ?? new Date();
  });
  /**
   * How this record repeats, if it does.
   *
   * Offered on NEW records only. Turning an existing row into a rule would beg
   * the question of what the row already written was — the first occurrence, or
   * something separate — and there is no answer that is not surprising half the
   * time. Rules are managed on the Recurring screen once they exist.
   */
  const [repeat, setRepeat] = useState<Repeat | null>(null);
  const [repeatOpen, setRepeatOpen] = useState(startRepeating === '1' && !id);

  /**
   * Receipts, held in state until the record is saved.
   *
   * The BYTES are already on disk — `stageAttachment` writes them the moment
   * the picker returns, because the camera leaves its output in a cache Android
   * may reclaim. The ROWS are written by `syncAttachments` in `onSave`, so
   * backing out of this screen leaves the ledger untouched exactly like every
   * other field here. A file left behind that way is collected by the orphan
   * sweep on the next launch.
   */
  const [attached, setAttached] = useState<StagedAttachment[]>(() =>
    id ? stagedFromRows(listAttachments(db, id)) : []
  );
  const [viewing, setViewing] = useState<StagedAttachment | null>(null);
  /**
   * The labels on this record.
   *
   * Inherited from the source the way the note and the category are: a refund,
   * a reversal and a duplicate all belong to whatever the original belonged to,
   * and re-picking the project by hand is exactly the re-typing these shortcuts
   * exist to remove.
   */
  const [allTags, setAllTags] = useState(() => listTags(db));
  const [tagIds, setTagIds] = useState<string[]>(() => {
    const from = existing ?? source;
    return from ? tagsForRecord(db, from.id).map((tag) => tag.id) : [];
  });
  const [tagSheet, setTagSheet] = useState(false);
  const [attaching, setAttaching] = useState(false);
  /**
   * The notes field is showing the camera. Only ever by asking — the camera
   * button, holding +, the Receipt shortcut — never on opening a record.
   */
  const [viewfinder, setViewfinder] = useState(false);
  /**
   * The notes field is the MICROPHONE: `listening` while the panel is shown,
   * `hearing` while the clip is with Gemini. Like the camera, only by asking.
   */
  const [listening, setListening] = useState(false);
  const [hearing, setHearing] = useState(false);
  const [voiceProblem, setVoiceProblem] = useState<VoiceProblem | null>(null);
  /** Read the photo the viewfinder takes: true when it was opened to scan. */
  const readAfterCapture = useRef(false);
  /** The receipt currently being read, so only its own badge spins. */
  const [readingFile, setReadingFile] = useState<string | null>(null);
  const [picking, setPicking] = useState<'date' | 'time' | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  /**
   * Which pickers the `=` flow has already put in front of the user.
   *
   * Editing starts with everything answered: an existing record's account and
   * category were chosen once already, so re-prompting for them would make `=`
   * useless for the common edit, which is changing the amount.
   */
  const [offered, setOffered] = useState<Sheet[]>(() =>
    existing ? ['account', 'toAccount', 'category'] : []
  );

  const account = accounts.find((a) => a.id === accountId);
  const homeCurrency = useSetting('homeCurrency');
  // The HOME currency when there is no account, never a hardcoded 'EGP'. This
  // app is not an Egyptian app that others may use; a literal here is a wrong
  // currency on the screen of everyone it is wrong for.
  const currency = account?.currency ?? homeCurrency;

  const [calc, setCalc] = useState(() => {
    if (rule) return calcFromMinor(rule.amountMinor, rule.currency);
    if (draft && draft.amountMinor !== null) {
      // In the currency the MESSAGE named. Scaling by the account's decimals
      // instead turns "USD 50.00" into 5000 minor units read as EGP.
      return calcFromMinor(draft.amountMinor, draft.currency || currency);
    }
    const from = existing ?? source;
    return from ? calcFromMinor(from.amountMinor, from.currency) : initialCalc();
  });

  /**
   * A record in an account that does not hold the home currency needs a rate,
   * or its value is unknowable and every month total that includes it is wrong.
   * Defaulting to 1 would be worse than asking: it looks like an answer.
   */
  const foreign = currency.toUpperCase() !== homeCurrency.toUpperCase();

  /**
   * SPENT ABROAD ON A CARD.
   *
   * A card denominated in EGP and used in Rome is charged in EGP at the bank's
   * rate, plus whatever commission the card charges. The amount that moves the
   * account is therefore the settled EGP — store the euros and the balance can
   * never agree with the statement.
   *
   * Offered only when the card is held in the home currency: a EUR purchase on
   * a USD card in an EGP ledger would need two rates at once, and two rate
   * fields on one screen is a worse answer than not offering it. Not offered
   * when editing either — rewriting a purchase and its fee together is a
   * different job from editing one row.
   */
  // hasCardProfile, not isLiability: a loan is debt but charges no
  // foreign-transaction commission, and `createCardPurchase` would write it one.
  const cardAccount = !!account && hasCardProfile(account.type);
  /**
   * Still not offered when EDITING, and the reason is the save path rather than
   * the screen: a purchase abroad writes the settled charge AND the card's
   * commission as two rows, which `createCardPurchase` does and `updateRecord`
   * does not. Enabling the control here would show an affordance that silently
   * did nothing. What editing needs is to SEE the original — that is rendered
   * below, from the columns the row already carries.
   */
  const canGoAbroad = cardAccount && !foreign && type === 'expense' && !existing;
  const [abroad, setAbroad] = useState<string | null>(() =>
    // A bank message naming a currency the card is not held in IS a purchase
    // made abroad, arriving from the other direction. Seeding this is what
    // stops "USD 50.00" being entered as fifty pounds.
    draft?.abroad ?? null
  );
  // Deliberately NOT part of `Sheet`: that union is the one-handed flow's walk,
  // and the flow key would then insist on this optional step.
  const [abroadSheet, setAbroadSheet] = useState(false);
  const [abroadRateText, setAbroadRateText] = useState('');
  const abroadRate = Number(abroadRateText);
  const abroadRateValid =
    abroadRateText.trim() !== '' && Number.isFinite(abroadRate) && abroadRate > 0;
  // The currency the KEYPAD is entering. Everything below follows this.
  const entryCurrency = abroad ?? currency;
  const [rateText, setRateText] = useState(() =>
    existing && existing.fxRate !== 1 ? String(existing.fxRate) : ''
  );
  const fxRate = Number(rateText);
  const rateValid = rateText.trim() !== '' && Number.isFinite(fxRate) && fxRate > 0;

  /**
   * Where the number in the rate field came from, so the screen can say. A rate
   * the user typed and a rate a central bank published are not the same claim,
   * and only one of them should carry a date.
   */
  const [rateSource, setRateSource] = useState<string | null>(null);
  const [rateError, setRateError] = useState<string | null>(null);
  const [fetchingRate, setFetchingRate] = useState(false);

  const fetchFor = useCallback(
    async (from: string) => {
      setFetchingRate(true);
      setRateError(null);
      try {
        const fetched = await fetchRate(from, homeCurrency);
        setRateText(String(fetched.rate));
        const age = ageInDays(fetched.date, new Date());
        // Central banks do not publish at weekends, so an older date is normal
        // rather than an error — but it has to be visible, because a Friday
        // rate used on a Monday is a real difference in what something cost.
        setRateSource(
          age <= 0
            ? `Frankfurter · ${formatRateDate(fetched.date)}`
            : `Frankfurter · ${formatRateDate(fetched.date)} (${age}d old)`
        );
      } catch (error) {
        setRateSource(null);
        setRateError(error instanceof RateError ? error.message : 'Could not fetch the rate.');
      } finally {
        setFetchingRate(false);
      }
    },
    [homeCurrency]
  );

  // Plain function for the same reason as fetchAbroadRate below: once the
  // component grew a second rate to fetch, the compiler could no longer prove
  // this useCallback's deps and gave up optimising the entire file.
  const onFetchRate = () => void fetchFor(currency);

  /**
   * Paying a card: fill in what it owes.
   *
   * Not a button anywhere — transferring into a card IS paying it, and the app
   * already has that. All that was missing was the amount, which otherwise
   * means leaving the screen to look it up and typing it back in.
   *
   * ONLY when nothing has been typed yet. A prefill that overwrites what
   * someone has already entered is worse than no prefill: it is a silent edit
   * to a number they chose, and a part payment is completely normal.
   */
  function onPickToAccount(pickedId: string) {
    if (type !== 'transfer' || existing) return;
    if (calc.entry !== '0' || calc.pendingOp !== null) return;

    const target = accounts.find((a) => a.id === pickedId);
    // isLiability here, not hasCardProfile: paying down a loan is the same
    // gesture as paying off a card, and both have something to settle.
    if (!target || !isLiability(target.type)) return;
    // Only a card in DEBT has something to settle; one in credit does not.
    const owed = -accountBalance(db, pickedId);
    if (owed <= 0) return;

    setCalc(calcFromMinor(owed, target.currency));
  }

  /**
   * The rate INTO THE CARD'S currency, which is a different question from the
   * one `fetchFor` answers — that one converts to the home currency for
   * reporting. Here the card is about to be charged in its own currency, and
   * that is the number the statement will show.
   *
   * Every failure still ends with the field simply staying manual, and says so.
   */
  // A plain function, not a useCallback: the React Compiler memoizes this
  // component, and a manual useCallback here is what made it give up on the
  // whole file — "existing memoization could not be preserved" disables the
  // optimisation for every hook in the component, not just this one.
  async function fetchAbroadRate() {
    if (!abroad) return;
    setFetchingRate(true);
    setRateError(null);
    try {
      const fetched = await fetchRate(abroad, currency);
      setAbroadRateText(String(fetched.rate));
    } catch (error) {
      setRateError(error instanceof RateError ? error.message : 'Could not fetch the rate.');
    } finally {
      setFetchingRate(false);
    }
  }

  /**
   * Fetching is triggered by CHOOSING the account, not by opening the screen.
   *
   * An effect on mount would put a network request in front of every record,
   * including the overwhelming majority that are in the home currency and need
   * no rate at all — and it would fire again on every remount. Selecting a
   * foreign account is the moment a rate becomes necessary, so that is where it
   * happens; the button covers everything else.
   *
   * Never for an existing record: its rate is history, and today's number must
   * not quietly overwrite what something actually cost.
   */
  const onPickAccount = useCallback(
    (pickedId: string) => {
      setAccountId(pickedId);
      setSheet(null);

      const picked = accounts.find((a) => a.id === pickedId);
      const pickedCurrency = picked?.currency ?? homeCurrency;
      const nowForeign = pickedCurrency.toUpperCase() !== homeCurrency.toUpperCase();
      if (nowForeign && !existing && rateText.trim() === '') {
        void fetchFor(pickedCurrency);
      }
    },
    [accounts, existing, fetchFor, homeCurrency, rateText]
  );

  /**
   * Opened on a bank message with Settings › Artificial intelligence › Bank messages › *Fetch
   * exchange rates* on: ask for the rate the message needs straight away, as
   * "Add it" does. The exception to "never fetch on mount" above, because here
   * the screen KNOWS a rate is needed — and the person asked for it. Once per
   * mount, and only into an empty field; a failure says why and stays manual.
   */
  const bankAutoRate = useSetting('bankAutoRate');
  useEffect(() => {
    if (!draft || !bankAutoRate) return;
    // A tick later, not inside the effect: the fetchers set state at once.
    const start = setTimeout(() => {
      if (abroad && abroadRateText.trim() === '') void fetchAbroadRate();
      else if (!abroad && foreign && rateText.trim() === '') void fetchFor(currency);
    }, 0);
    return () => clearTimeout(start);
    // Deliberately once, on open: later edits are the person's to make.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Only categories of the matching kind are offered — a category is income XOR
  // expense, so showing all of them would just invite an invalid pick.
  const categoryTree = useMemo(
    () => (type === 'transfer' ? [] : listCategoryTree(db, type)),
    [type]
  );
  /**
   * Parents and children in one list.
   *
   * What a receipt reader needs: the model is offered every name it could
   * legitimately return, and a returned name is matched back against the same
   * set. Restricting it to top-level categories would mean "Restaurants" — the
   * one a receipt actually names — could never be matched.
   */
  const flatCategories = useMemo(
    () => categoryTree.flatMap((n) => [n, ...n.children]),
    [categoryTree]
  );
  const category = useMemo(
    () => flatCategories.find((c) => c.id === categoryId),
    [flatCategories, categoryId]
  );

  const amountMinor = committedMinor(calc, entryCurrency);

  /**
   * What the card will actually be charged. An ESTIMATE — the bank settles days
   * later at its own rate — which is what "Update balance" on the account is
   * for. An estimate you can correct beats a blank you forget to fill in.
   */
  const abroadPreview =
    abroad && abroadRateValid && amountMinor !== null && amountMinor > 0
      ? foreignPurchase(
          convertMinor(amountMinor, abroad, currency, abroadRate),
          account?.foreignFeeBp
        )
      : null;
  const homePreview =
    foreign && rateValid && amountMinor !== null
      ? convertMinor(amountMinor, currency, homeCurrency, fxRate)
      : null;

  const canSave =
    amountMinor !== null &&
    amountMinor > 0 &&
    !!accountId &&
    // Without a rate the record cannot be valued, so saving it would put a
    // number into the month total that means nothing.
    (!foreign || rateValid) &&
    // Same rule for a purchase abroad: without a rate there is no settled
    // amount, so the card would move by a number nobody computed.
    (!abroad || abroadRateValid) &&
    (type !== 'transfer' || (!!toAccountId && toAccountId !== accountId));

  /**
   * What `=` will do on the next press. Computed every render because it also
   * drives the key's label — see src/lib/record-flow.ts for why the key cannot
   * just say "=".
   */
  const flow = nextAction({
    hasPendingOp: calc.pendingOp !== null,
    type,
    accountId: accountId || null,
    toAccountId,
    categoryId,
    amountMinor,
    offered,
  });

  function openSheet(next: Sheet) {
    setOffered((current) => (current.includes(next) ? current : [...current, next]));
    setSheet(next);
  }

  /**
   * The keypad drives the whole screen. The pickers are at the top and the keys
   * at the bottom, so without this, logging a spend one-handed means reaching
   * across the phone twice.
   */
  function advance() {
    switch (flow.kind) {
      case 'evaluate':
        setCalc((state) => equals(state, entryCurrency));
        return;
      case 'open':
        openSheet(flow.sheet);
        return;
      case 'save':
        onSave();
        return;
      case 'incomplete':
        setHint(flow.message);
    }
  }

  function onKey(press: KeyPress) {
    setError(null);
    setHint(null);

    // `=` is handled outside the calculator: it only evaluates while a sum is
    // pending, and otherwise moves the record along.
    if (press.kind === 'equals') {
      advance();
      return;
    }

    setCalc((state) => {
      switch (press.kind) {
        case 'digit':
          return inputDigit(state, press.value, entryCurrency);
        case 'dot':
          return inputDot(state, entryCurrency);
        case 'op':
          return inputOp(state, press.value, entryCurrency);
      }
    });
  }

  /**
   * `onValueChange` fires only when a value is actually chosen — cancelling
   * goes to `onDismiss` — so there is no event type to check here. (The older
   * `onChange` callback, which received both, is deprecated in v9.)
   */
  function onPickDateTime(_event: unknown, picked: Date) {
    const mode = picking;
    setPicking(null);

    // The picker hands back a whole Date, so keep the half the user was not
    // editing — otherwise choosing a date silently resets the time to midnight.
    setOccurredAt((current) => {
      const next = new Date(current);
      if (mode === 'date') {
        next.setFullYear(picked.getFullYear(), picked.getMonth(), picked.getDate());
      } else {
        next.setHours(picked.getHours(), picked.getMinutes(), 0, 0);
      }
      return next;
    });
  }

  /**
   * Both attach buttons, sharing one guard and one error surface.
   *
   * `attaching` is not decoration: the camera and the file picker both leave
   * and re-enter the screen, and a second tap while the first is still
   * resolving would run two pickers over one piece of state.
   */
  function pick(source: 'camera' | 'files'): Promise<StagedAttachment | null> {
    return attach(source === 'camera' ? attachFromCamera : attachFromFiles);
  }

  async function attach(produce: () => Promise<PickOutcome>): Promise<StagedAttachment | null> {
    if (attaching) return null;
    setAttaching(true);
    setError(null);
    try {
      const outcome = await produce();
      if (outcome.cancelled) return null;

      setAttached((current) =>
        // Named by content hash, so the same receipt picked twice is the same
        // entry. Appending it again would show two identical thumbnails.
        current.some((a) => a.fileName === outcome.attachment.fileName)
          ? current
          : [...current, outcome.attachment]
      );
      // Returned so the capture shortcut can read the very photo it just took
      // without waiting for state to settle.
      return outcome.attachment;
    } catch (e) {
      // An AttachmentError says something the user can act on — the file is too
      // big, the type is not supported, the camera permission is off. Anything
      // else is a real fault and gets a generic line plus a warning in the log.
      if (e instanceof AttachmentError) {
        setError(e.message);
      } else {
        console.warn('[attachments] could not attach', e);
        setError('Could not attach that file.');
      }
      return null;
    } finally {
      setAttaching(false);
    }
  }

  /**
   * The viewfinder's shutter: attach at once, close, and — when it was opened
   * to scan a receipt — read it. Closing FIRST, so the thumbnail arriving in
   * the strip is what the person sees next; that thumbnail is the confirmation.
   */
  async function onCapture(photo: CapturedPhoto) {
    setViewfinder(false);
    const taken = await attach(async () => ({ cancelled: false, attachment: await attachPhoto(photo) }));
    if (taken && readAfterCapture.current && aiEnabled) await onRead(taken);
    readAfterCapture.current = false;
  }

  /** The phone's own camera app, for night mode or a phone where ours fails. */
  async function onCameraApp() {
    setViewfinder(false);
    const taken = await pick('camera');
    if (taken && readAfterCapture.current && aiEnabled) await onRead(taken);
    readAfterCapture.current = false;
  }

  const closeViewfinder = useCallback(() => {
    setViewfinder(false);
    readAfterCapture.current = false;
  }, []);

  /**
   * Read a receipt and fill in the form.
   *
   * IT OVERWRITES. Every field the model could read replaces what is there,
   * rather than filling only the blanks or marking its guesses — because the
   * point is to glance at a filled-in form and save it, and a half-filled form
   * you then have to audit field by field is slower than typing it. Nothing is
   * written to the ledger here: Cancel is the undo.
   *
   * Every failure ends with the form exactly as it was and a sentence saying
   * why. A dead network, a wrong key, or a model that cannot read a crumpled
   * receipt must never stop a record being saved — the same rule the rate fetch
   * has lived under since the beginning.
   */
  async function onRead(attachment: StagedAttachment) {
    if (readingFile) return;
    setReadingFile(attachment.fileName);
    setError(null);
    try {
      const key = await getGeminiKey();
      if (key === null) {
        // Not an error — the feature is optional and simply not set up. The
        // sentence names the screen that fixes it.
        setError('Add a Gemini API key in Settings to read receipts.');
        return;
      }

      const reading = await readReceipt(
        key,
        geminiModel,
        await attachmentAsBase64(attachment.fileName),
        attachment.mimeType,
        {
          // The model picks from the user's OWN categories or returns nothing;
          // a category this ledger does not have is worse than none.
          categoryNames: flatCategories.map((c) => c.name),
          guidance: receiptGuidance,
          fallbackCurrency: currency,
        }
      );

      if (isEmptyReading(reading)) {
        setError('Nothing could be read from that file. Enter it by hand.');
        return;
      }

      if (reading.amountMinor !== null) setCalc(calcFromMinor(reading.amountMinor, currency));
      // The shop AND what was in the basket. A total three months old says what
      // a record cost; the contents are what say what it was.
      // APPENDED, never assigned. This replaced the note outright, so a receipt
      // photographed after typing threw the typing away — silently, while the
      // user was watching the amount appear.
      setNote((current) =>
        noteWithReading(current, receiptNote(reading), { leaveRoom: density !== 'tight' })
      );
      if (reading.occurredOn !== null) {
        // Midday, like every other date this screen sets: a date built at
        // midnight lands on the previous day in any timezone behind UTC.
        setOccurredAt(new Date(`${reading.occurredOn}T12:00:00`));
      }
      const matched = matchCategory(reading.category, flatCategories);
      if (matched) setCategoryId(matched.id);
    } catch (e) {
      if (e instanceof GeminiError || e instanceof AttachmentError) {
        setError(e.message);
      } else {
        console.warn('[record] reading a receipt failed', e);
        setError('Could not read that receipt.');
      }
    } finally {
      setReadingFile(null);
    }
  }

  /**
   * The hold-the-plus-button shortcut: camera, then read, then stop.
   *
   * Runs exactly ONCE per mount, guarded by a ref rather than by state — a
   * state guard would re-render, and this must not depend on or disturb the
   * render cycle. It also deliberately does nothing when the camera is
   * cancelled: backing out of the camera leaves the ordinary empty record
   * screen, which is a reasonable thing to have asked for by accident.
   */
  const captureStarted = useRef(false);
  useEffect(() => {
    if (capture !== '1' || captureStarted.current) return;
    captureStarted.current = true;
    // The viewfinder, opened to SCAN: whatever it takes is read straight away.
    readAfterCapture.current = true;
    setViewfinder(true);
  }, [capture]);

  /**
   * SPEAK A NEW RECORD. Only a blank one: an edit, a refund, a repeat and a
   * bank message all open already filled in for the person to confirm, and a
   * clip that rewrote those fields would undo exactly what they came for.
   */
  const canSpeak = ai.voice && !existing && !source && !rule && !bankMessage;
  const recorder = useVoiceRecorder({
    onClip: (clip) => void hear(clip),
    onProblem: setVoiceProblem,
    onInterrupted: () => setListening(false),
  });

  function openVoice() {
    setError(null);
    if (!canSpeak) {
      // Only reachable from the shortcut or the widget, which cannot know.
      setError(
        ai.voice
          ? 'Speak a new record from the + button.'
          : 'Speaking a record needs a Gemini key and Voice on, in Settings › Artificial intelligence.'
      );
      return;
    }
    setViewfinder(false);
    setVoiceProblem(null);
    setListening(true);
    void recorder.start();
  }

  const closeVoice = useCallback(() => {
    void recorder.cancel();
    setListening(false);
    setVoiceProblem(null);
  }, [recorder]);

  /**
   * Fill the form from what was said — the receipt rule: every field heard
   * replaces what is there, nothing is saved, and Cancel is the undo. What was
   * SAID goes at the foot of the note, because a misheard name is only
   * catchable by somebody who can see the words — and kept there, it stays
   * catchable after saving too.
   */
  async function hear(clip: VoiceClip) {
    setHearing(true);
    try {
      const key = await getGeminiKey();
      if (key === null) {
        setVoiceProblem({ message: 'Add a Gemini API key in Settings to speak records.' });
        return;
      }
      const reading = await readVoice(key, geminiModel, clip, {
        today: new Date(),
        accountNames: accounts.map((a) => a.name),
        // Both kinds: the model decides spent or received, and the name is
        // matched against that side's list below.
        categoryNames: [
          ...listCategoryTree(db, 'expense').flatMap((n) => [n, ...n.children]),
          ...listCategoryTree(db, 'income').flatMap((n) => [n, ...n.children]),
        ].map((c) => c.name),
        homeCurrency,
        fallbackCurrency: currency,
        guidance: voiceGuidance,
      });

      if (isEmptyVoiceReading(reading)) {
        setVoiceProblem({
          message: reading.transcript
            ? `Heard “${reading.transcript}”, but no record in it. Try again, or type it.`
            : 'Nothing could be heard. Try again, or type it.',
        });
        return;
      }

      const nextType = reading.type ?? type;
      if (reading.type) setType(reading.type);
      const from = matchAccount(reading.account, accounts);
      if (from) onPickAccount(from.id);
      const to = nextType === 'transfer' ? matchAccount(reading.toAccount, accounts) : null;
      if (to && to.id !== (from?.id ?? accountId)) setToAccountId(to.id);

      const lands = (from ?? account)?.currency ?? homeCurrency;
      if (reading.amountMinor !== null) {
        // Scaled by the currency it was parsed in; re-scaled only when the
        // account it lands on keeps a different number of decimal places.
        const parsedIn = reading.currency ?? currency;
        setCalc(calcFromMinor(convertMinor(reading.amountMinor, parsedIn, lands, 1), lands));
      }

      if (nextType !== 'transfer') {
        const side = listCategoryTree(db, nextType).flatMap((n) => [n, ...n.children]);
        // A category of the other side cannot stay once the side has changed.
        setCategoryId(matchCategory(reading.category, side)?.id ?? (nextType !== type ? null : categoryId));
      }
      // APPENDED, like a receipt, and with no room above: what was said IS the
      // comment, not a reading under one.
      setNote((current) => spokenNote(current, reading));
      if (reading.occurredOn !== null) setOccurredAt(new Date(`${reading.occurredOn}T12:00:00`));

      setListening(false);
      // The one thing the form cannot show: a currency it has no field for.
      if (reading.currency && reading.currency.toUpperCase() !== lands.toUpperCase()) {
        setHint(`You said ${reading.currency}; this account is in ${lands} — check the amount.`);
      }
    } catch (e) {
      if (!(e instanceof GeminiError)) console.warn('[record] reading speech failed', e);
      setVoiceProblem({ message: e instanceof GeminiError ? e.message : 'Could not read what you said.' });
    } finally {
      setHearing(false);
    }
  }

  // The Voice shortcut and widget tile: listen once, on arrival.
  const voiceStarted = useRef(false);
  useEffect(() => {
    if (voice !== '1' || voiceStarted.current || ai.hasKey === null) return;
    voiceStarted.current = true;
    openVoice();
    // openVoice reads the latest state; this runs once per mount by the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice, ai.hasKey]);

  function onSave() {
    if (!canSave || amountMinor === null) return;
    try {
      /**
       * Which row the receipts belong to.
       *
       * Every branch below has to set it, because there is no sensible default:
       * guessing wrong would file a receipt against the wrong record, and a
       * transfer writes TWO rows so even "the one that was created" is
       * ambiguous. The commission row on a foreign card purchase is the same
       * question — the receipt is for the purchase, never for the bank's fee.
       */
      let savedId: string;

      if (existing) {
        savedId = existing.id;
        if (editingTransfer) {
          updateTransfer(db, existing.id, {
            fromAccountId: accountId,
            toAccountId: toAccountId!,
            amountMinor,
            currency,
            fxRate: foreign ? fxRate : 1,
            homeCurrency,
            note: note.trim() || null,
            occurredAt,
          });
        } else {
          updateRecord(db, existing.id, {
            type: type as 'expense' | 'income',
            isRefund,
            accountId,
            categoryId,
            amountMinor,
            currency,
            fxRate: foreign ? fxRate : 1,
            homeCurrency,
            note: note.trim() || null,
            occurredAt,
          });
        }
      } else if (type === 'transfer') {
        const { out } = createTransfer(db, {
          fromAccountId: accountId,
          toAccountId: toAccountId!,
          amountMinor,
          currency,
          fxRate: foreign ? fxRate : 1,
          homeCurrency,
          note: note.trim() || null,
          occurredAt,
          // Only when the ends are still the ones this reverses. The pickers
          // stay live, so a reversal whose accounts have been changed by hand
          // is an ordinary transfer and must not claim to undo anything.
          reversesId: reversalSource && stillReverses ? reversalSource.id : null,
        });
        // The leg money LEAVES on. A transfer's receipt describes the payment,
        // and the paying side is the one a user would look for it on.
        savedId = out.id;
      } else if (abroad) {
        // A purchase abroad on a card writes the settled charge AND the card's
        // commission, in one transaction. See createCardPurchase.
        const { purchase } = createCardPurchase(db, {
          accountId,
          categoryId,
          amountMinor,
          originalCurrency: abroad,
          fxRate: abroadRate,
          homeCurrency,
          note: note.trim() || null,
          occurredAt,
        });
        // The purchase, never the commission row — the receipt is for what was
        // bought, and the fee is the bank's own line.
        savedId = purchase.id;
      } else {
        savedId = createRecord(db, {
          type,
          accountId,
          categoryId,
          amountMinor,
          currency,
          fxRate: foreign ? fxRate : 1,
          homeCurrency,
          isRefund,
          note: note.trim() || null,
          occurredAt,
          recurringRuleId: fromRule ?? null,
          // The purchase this hands back. Known since the screen opened and
          // thrown away until now, which is why a refund could say it WAS one
          // but never which record it came from.
          reversesId: refundOf && source ? source.id : null,
        }).id;
      }

      /**
       * The receipts, once there is something to attach them to.
       *
       * After the record is written, for the same reason `markHandled` is:
       * attaching first and then failing the save would leave rows pointing at
       * a transaction that does not exist.
       *
       * The sweep runs only when something was actually removed. A receipt
       * taken off a record is usually the last thing pointing at that file, and
       * leaving it on disk would keep it in every backup from then on — for a
       * photo no screen shows.
       */
      // AFTER the record exists, for the same reason the attachments are: rows
      // pointing at a transaction that failed to save would be rows about
      // nothing. And on `savedId`, which for a transfer is the OUTGOING leg —
      // tagging both would double every tag total silently.
      setRecordTags(db, savedId, tagIds);

      const changed = syncAttachments(db, savedId, attached);
      if (changed.removed > 0) sweepOrphans();

      // Only after the write succeeded. Advancing first would lose the
      // occurrence if the save then threw.
      if (fromRule && dueOn) markHandled(db, fromRule, dueOn);

      // Same rule for a bank message: told after the record exists, so backing
      // out or failing to save leaves it in the queue rather than losing it.
      if (bankMessage) markSaved(db, bankMessage.id, savedId);

      /**
       * Turn this record into a standing order.
       *
       * The rule starts on THIS record's date, and is then advanced straight
       * past it — the record for today has just been written, and a rule that
       * still owed it would offer the same payment again on the records list a
       * second later. What it owes begins at the next occurrence.
       */
      if (repeat && !isEdit) {
        const startsOn = toYmd(occurredAt);
        const rule = createRule(db, {
          name: note.trim() || category?.name || 'Recurring',
          type: type === 'transfer' ? 'transfer' : (type as 'expense' | 'income'),
          accountId,
          counterAccountId: type === 'transfer' ? toAccountId : null,
          categoryId: type === 'transfer' ? null : categoryId,
          amountMinor,
          currency,
          note: note.trim() || null,
          frequency: repeat.frequency,
          interval: repeat.interval,
          anchorDay: repeat.anchorDay,
          startsOn,
          endsOn: repeat.endsOn,
        });
        // The record for today has just been written, but it was written
        // before this rule existed, so it does not carry the link that would
        // mark the occurrence handled. Close it out explicitly, or the rule
        // proposes the very payment that created it.
        markHandled(db, rule.id, startsOn);
      }

      router.back();
    } catch (e) {
      // An InvariantError is the user's mistake and worth showing verbatim;
      // anything else is a real fault and gets a generic line.
      setError(
        e instanceof InvariantError ? e.message : 'Could not save this record. Please try again.'
      );
    }
  }

  // The balance, not the currency code — the currency is already visible in the
  // formatted amount, and "which account still has money in it" is the actual
  // question being asked at the moment of picking one.
  const optionFor = (a: (typeof accounts)[number], heading?: string): PickerOption => ({
    id: a.id,
    label: a.name,
    icon: a.icon,
    color: a.color,
    detail: money(a.balanceMinor, a.currency),
    detailTone: a.balanceMinor < 0 ? ('negative' as const) : ('neutral' as const),
    heading,
  });
  /**
   * SET-ASIDE ACCOUNTS ONLY WHERE MONEY MOVES IN OR OUT OF THEM.
   *
   * An emergency fund is not where a purchase is logged, so income and expense
   * never offer it. A transfer is how money gets put away (and taken back), so
   * both transfer pickers list it last, under its own heading. The account a
   * record is ALREADY on is always offered — editing a record on the fund, or
   * a bank message that named it, must not show a picker missing its own
   * selection.
   */
  const counted = accounts.filter((a) => !a.setAside);
  const putAway = accounts.filter((a) => a.setAside);
  const accountOptions: PickerOption[] =
    type === 'transfer'
      ? [
          ...counted.map((a) => optionFor(a)),
          ...putAway.map((a, i) => optionFor(a, i === 0 ? 'Set aside' : undefined)),
        ]
      : [
          ...counted.map((a) => optionFor(a)),
          ...putAway.filter((a) => a.id === accountId).map((a) => optionFor(a, 'Set aside')),
        ];
  const toAccountOptions: PickerOption[] = [...counted, ...putAway]
    .filter((a) => a.id !== accountId)
    .map((a, i, list) =>
      optionFor(a, a.setAside && !list[i - 1]?.setAside ? 'Set aside' : undefined)
    );

  const categoryOptions: PickerOption[] = categoryTree.flatMap((node) => [
    { id: node.id, label: node.name, icon: node.icon, color: node.color },
    ...node.children.map((child) => ({
      id: child.id,
      label: child.name,
      icon: child.icon,
      color: child.color,
      indented: true,
    })),
  ]);

  /**
   * Editing cannot turn a record into a transfer or back — that changes how many
   * rows exist. Delete and re-add is clearer than a silent restructure.
   */
  const typeLocked = (value: RecordType) =>
    isEdit && (editingTransfer ? value !== 'transfer' : value === 'transfer');

  /**
   * Split-screen is a first-class way this screen gets used: half the display
   * shows the bank notification, half logs the record. See src/lib/layout.ts.
   *
   * The structure is the fix, and the density table is only the polish. The
   * amount, the keypad and the date row are PINNED to the bottom; everything
   * above them lives in a ScrollView. However short the window gets, the keys
   * stay on screen and the squeeze is absorbed by scrolling instead of by
   * pushing the keypad off the bottom edge.
   */
  const pad = byDensity(density, { regular: 'py-3', compact: 'py-2', tight: 'py-1.5' });
  const gap = byDensity(density, { regular: 'mb-3', compact: 'mb-2', tight: 'mb-1.5' });
  const amountText = byDensity(density, {
    regular: 'text-4xl',
    compact: 'text-3xl',
    tight: 'text-2xl',
  });
  // The note keeps a floor rather than a fixed height: with room it grows like a
  // web textarea, without room it stops at something still usable.
  const noteMinHeight = byDensity(density, { regular: 120, compact: 76, tight: 48 });
  /**
   * The block above the amount, sized so a long note scrolls INSIDE its field
   * rather than taking the pickers with it — see `fittedNoteBlock`. Measured
   * from three layouts, held in a ref because they arrive as separate events.
   */
  const measured = useRef({ viewport: 0, content: 0, note: 0 });
  const [noteBlock, setNoteBlock] = useState<number | null>(null);
  // The bar that floats over the foot of the note: tags, receipts, buttons.
  // Its height is room the text needs beneath its last line.
  const [noteBar, setNoteBar] = useState(0);
  const noteScroll = useRef<ScrollView>(null);
  // Whether the caret is at the end of a note being typed — the one case in
  // which a new line must be scrolled into view above the bar.
  const typingAtEnd = useRef(false);
  const refitNote = (part: 'viewport' | 'content' | 'note', height: number) => {
    measured.current[part] = height;
    const next = fittedNoteBlock({ ...measured.current, noteMin: noteMinHeight + noteBar });
    if (next !== null && (noteBlock === null || Math.abs(next - noteBlock) > 1)) setNoteBlock(next);
  };
  // The camera takes the note's place but needs more room than an empty note:
  // below this the shutter and its controls crowd the picture. The scroll view
  // gives way instead — the same floor-then-scroll rule the note follows.
  const viewfinderMinHeight = byDensity(density, { regular: 260, compact: 200, tight: 200 });
  // Below this there is not enough height for a labelled picker row AND a note
  // block, so they merge into one line. See the comment at that branch.
  const compact = density === 'tight';

  const voicePanel = (
    <VoicePanel
      phase={recorder.phase}
      reading={hearing}
      elapsedMs={recorder.elapsedMs}
      level={recorder.level}
      problem={voiceProblem}
      onDone={() => void recorder.finish()}
      onCancel={closeVoice}
      onRetry={openVoice}
    />
  );

  return (
    <View
      className="flex-1 bg-ground"
      style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
      testID="record-screen">
      <RepeatSheet
        visible={repeatOpen}
        value={repeat}
        startsOn={toYmd(occurredAt)}
        onClose={() => setRepeatOpen(false)}
        onChange={setRepeat}
      />
      <AttachmentViewer attachment={viewing} onClose={() => setViewing(null)} />
      <View className={`relative flex-row items-center justify-between px-4 ${pad}`}>
        <Pressable
          onPress={() => router.back()}
          testID="record-cancel"
          accessibilityRole="button"
          className="h-10 justify-center rounded-lg border border-line px-5 active:opacity-70">
          <Text className="text-sm font-medium text-muted">Cancel</Text>
        </Pressable>

        {/* Centred on the SCREEN, not on the space left over.
            Laid out in the flow between Cancel and the two buttons on the
            right, `justify-between` puts it wherever the leftover gap happens
            to be — so it drifted left the moment the repeat button widened that
            side. Taken out of the flow it stays put whatever the buttons do.

            `pointerEvents="none"` because it now overlays the whole row and
            would otherwise swallow taps aimed at the buttons underneath. */}
        <View className="absolute inset-0 items-center justify-center" pointerEvents="none">
          {/* Capped, and one line: it shares the row with Cancel, Repeat and
              Save, and at the phone's largest text it ran into them. */}
          <Text
            className="text-sm font-medium text-muted"
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
            testID="record-title">
            {/* Names the ACTION you are in, not the row that will result.
                Duplicating a refund still produces a refund, but "Refund" here
                would leave you wondering which of the two things you tapped. */}
            {isEdit
              ? 'Edit record'
              : refundOf
                ? 'Refund'
                : reversalSource
                  ? 'Reverse transfer'
                  : copyOf
                    ? 'Duplicate'
                    : 'New record'}
          </Text>
        </View>

        <View className="flex-row items-center gap-2">
          {/* Repeating is a property of the record you are entering, so it is
              set here rather than on a screen of its own — the amount, account
              and category pickers already live on this screen and should not be
              built a second time somewhere worse.

              An icon alone, so the WHOLE state is carried by how it looks: tinted
              and outlined in the accent when this record repeats, plain when it
              does not. The schedule in words lives in the sheet, where there is
              room for it and where it is being chosen. */}
          {!isEdit ? (
            <Pressable
              onPress={() => setRepeatOpen(true)}
              testID="record-repeat"
              accessibilityRole="button"
              accessibilityState={{ selected: !!repeat }}
              // Without a label this button is unreadable to a screen reader,
              // and the schedule is exactly what someone would want read out.
              accessibilityLabel={`Repeat: ${describeRepeat(repeat, toYmd(occurredAt))}`}
              className={`h-10 w-10 items-center justify-center rounded-lg border active:opacity-70 ${
                repeat ? 'border-accent bg-accent/15' : 'border-line'
              }`}>
              <Icon name="refresh" size={18} color={repeat ? palette.accent : palette.muted} />
            </Pressable>
          ) : null}

          <Pressable
            onPress={onSave}
            disabled={!canSave}
            testID="record-save"
            accessibilityRole="button"
            className={`h-10 justify-center rounded-lg px-7 active:opacity-80 ${
              canSave ? 'bg-accent' : 'bg-surface'
            }`}>
            <Text className={`text-sm font-semibold ${canSave ? 'text-accent-ink' : 'text-line'}`}>
              Save
            </Text>
          </Pressable>
        </View>
      </View>

      {/* While the note is showing, the block is pinned to a measured height
          (`fittedNoteBlock`): the window's, or everything's floor when that is
          taller. A long note then scrolls inside its own field and the pickers
          and the bar under it stay where they are.

          Otherwise — the first frame, the camera, the microphone, the one-line
          tight layout — `flexGrow: 1` lets whatever is there fill the spare
          room and the block scroll when there is none. The camera and the mic
          keep that because a fixed height measured with the note in place
          would clip their taller floor instead of letting it scroll. */}
      <View className="flex-1">
      <ScrollView
        className="flex-1"
        contentContainerStyle={
          noteBlock !== null && !compact && !viewfinder && !listening
            ? { height: noteBlock }
            : { flexGrow: 1 }
        }
        onLayout={(e) => refitNote('viewport', e.nativeEvent.layout.height)}
        onContentSizeChange={(_, height) => refitNote('content', height)}
        keyboardShouldPersistTaps="handled">
        <View className={`mx-4 flex-row rounded-lg bg-surface p-1 ${gap}`}>
          {TYPES.map(({ value, label }) => {
            const locked = typeLocked(value);
            return (
              <Pressable
                key={value}
                disabled={locked}
                onPress={() => {
                  setType(value);
                  setCategoryId(null);
                  setError(null);
                }}
                testID={`type-${value}`}
                accessibilityRole="button"
                // Which side is chosen is said only by a background shade, so
                // a screen reader — and a flow — would otherwise not know.
                accessibilityState={{ selected: type === value }}
                className={`flex-1 items-center rounded-md py-2 ${
                  type === value ? 'bg-raised' : ''
                }`}>
                <Text
                  className={`text-sm ${
                    type === value
                      ? 'font-semibold text-accent'
                      : locked
                        ? 'text-line'
                        : 'text-muted'
                  }`}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* One row instead of three when the window is short: the two pickers
            collapse to their icons and the note takes the rest of the line.
            That is ~120dp back, which is the difference between scrolling to
            reach the note and everything being on screen at once.

            The labels are what get dropped, and they are the right thing to
            drop: the account and category are each shown by their own icon and
            colour, which is how they are recognised in the list anyway. The
            accessible name still carries the full text. */}
        {compact ? (
          <View className={`mx-4 flex-row items-center gap-2 ${gap}`}>
            <PickerSquare
              label={`${type === 'transfer' ? 'From account' : 'Account'}: ${account?.name ?? 'choose'}`}
              icon={account?.icon}
              color={account?.color}
              onPress={() => openSheet('account')}
              testID="pick-account"
            />
            {type === 'transfer' ? (
              <PickerSquare
                label={`To account: ${accounts.find((a) => a.id === toAccountId)?.name ?? 'choose'}`}
                icon={accounts.find((a) => a.id === toAccountId)?.icon ?? 'transfer'}
                color={accounts.find((a) => a.id === toAccountId)?.color}
                onPress={() => openSheet('toAccount')}
                testID="pick-to-account"
              />
            ) : (
              <PickerSquare
                label={`Category: ${category?.name ?? 'choose'}`}
                icon={category?.icon ?? 'categories'}
                color={category?.color}
                onPress={() => openSheet('category')}
                testID="pick-category"
              />
            )}
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder="Notes"
              placeholderTextColor={palette.muted}
              testID="record-note"
              className="h-11 flex-1 rounded-lg bg-surface px-3 text-sm text-ink"
            />
            {/* One button here, not two, and no previews — see the comment in
                attachments.tsx. This row already carries two picker squares and
                the note; a preview strip would cost more height than the note
                has in a 340dp window. */}
            <AttachmentBar
              attachments={attached}
              onCamera={() => setViewfinder(true)}
              onFiles={() => pick('files')}
              onRemove={(fileName) =>
                setAttached((current) => current.filter((a) => a.fileName !== fileName))
              }
              onOpen={setViewing}
              onRead={aiEnabled ? onRead : undefined}
              reading={readingFile}
              onVoice={canSpeak ? openVoice : undefined}
              compact
              busy={attaching}
            />
          </View>
        ) : (
          <>
            <View className={`mx-4 flex-row gap-3 ${gap}`}>
              <PickerButton
                label={type === 'transfer' ? 'From' : 'Account'}
                value={account?.name}
                icon={account?.icon}
                color={account?.color}
                onPress={() => openSheet('account')}
                testID="pick-account"
              />
              {type === 'transfer' ? (
                <PickerButton
                  label="To"
                  value={accounts.find((a) => a.id === toAccountId)?.name}
                  icon={accounts.find((a) => a.id === toAccountId)?.icon}
                  color={accounts.find((a) => a.id === toAccountId)?.color}
                  onPress={() => openSheet('toAccount')}
                  testID="pick-to-account"
                />
              ) : (
                <PickerButton
                  label="Category"
                  value={category?.name}
                  icon={category?.icon ?? 'categories'}
                  color={category?.color}
                  onPress={() => openSheet('category')}
                  testID="pick-category"
                />
              )}
            </View>

            {/* Notes claims every pixel left between the pickers and the amount,
                the way a web textarea fills its container — down to a floor,
                below which it stops shrinking and the block scrolls instead.

                The receipts live INSIDE the same surface, at its foot, so the
                text field and its attachments read as one control rather than
                as a toolbar that happens to sit underneath a text box. */}
            {viewfinder ? (
              // The notes field BECOMES the camera: same place, same width, and
              // a floor of its own so the shutter never sits in a sliver.
              <View className={`mx-4 flex-1 ${gap}`} style={{ minHeight: viewfinderMinHeight }}>
                <InlineCamera onCapture={onCapture} onClose={closeViewfinder} onCameraApp={onCameraApp} />
              </View>
            ) : listening ? (
              // …or the microphone, on the same terms.
              <View className={`mx-4 flex-1 ${gap}`} style={{ minHeight: viewfinderMinHeight }}>
                {voicePanel}
              </View>
            ) : (
            <View className={`mx-4 flex-1 overflow-hidden rounded-lg bg-surface ${gap}`}>
              {/* The text scrolls UNDER the bar, the way a chat composer's text
                  passes beneath its toolbar, rather than stopping short of a
                  slice of the box the bar takes for itself.

                  The field grows with its text inside a scroll view of its own:
                  Android clips an input's text to its padding box, so an input
                  that scrolled itself could never draw a line behind the bar.
                  Its bottom padding is the bar's measured height — room to
                  scroll the last lines up clear of it, and no further. */}
              <ScrollView
                ref={noteScroll}
                nestedScrollEnabled
                keyboardShouldPersistTaps="handled"
                style={{ minHeight: noteMinHeight + noteBar }}
                contentContainerStyle={{ flexGrow: 1 }}
                onLayout={(e) => refitNote('note', e.nativeEvent.layout.height)}
                onContentSizeChange={() => {
                  // Typing at the end must never put the new line behind the
                  // bar, which Android's own caret-following knows nothing of.
                  if (typingAtEnd.current) noteScroll.current?.scrollToEnd({ animated: false });
                }}>
                <TextInput
                  value={note}
                  onChangeText={setNote}
                  placeholder="Add notes"
                  placeholderTextColor={palette.muted}
                  multiline
                  textAlignVertical="top"
                  testID="record-note"
                  onFocus={() => {
                    typingAtEnd.current = true;
                  }}
                  onBlur={() => {
                    typingAtEnd.current = false;
                  }}
                  onSelectionChange={(e) => {
                    typingAtEnd.current = e.nativeEvent.selection.end >= note.length;
                  }}
                  style={{ flexGrow: 1, paddingBottom: noteBar + 12 }}
                  className="px-4 pt-3 text-base text-ink"
                />
              </ScrollView>
              {/* Floating over the foot of the note, with the attach buttons,
                  because a label is a property of what was written rather than
                  a field of its own. `box-none` so a tap between the controls
                  lands on the text underneath. */}
              <View
                pointerEvents="box-none"
                className="absolute bottom-0 left-0 right-0 px-4 pb-3"
                onLayout={(e) => {
                  const height = Math.round(e.nativeEvent.layout.height);
                  if (height !== noteBar) setNoteBar(height);
                }}>
              <AttachmentBar
                leading={
                  <TagChips
                    names={allTags.filter((t) => tagIds.includes(t.id)).map((t) => t.name)}
                    onOpen={() => setTagSheet(true)}
                  />
                }
                attachments={attached}
                onCamera={() => setViewfinder(true)}
                onFiles={() => pick('files')}
                onRemove={(fileName) =>
                  setAttached((current) => current.filter((a) => a.fileName !== fileName))
                }
                onOpen={setViewing}
                onRead={aiEnabled ? onRead : undefined}
                reading={readingFile}
                onVoice={canSpeak ? openVoice : undefined}
                compact={false}
                busy={attaching}
              />
              </View>
            </View>
            )}
          </>
        )}
      </ScrollView>
      {/* In split-screen the note is one line, far too small for a picture, so
          the camera covers the whole scrolling half instead — pickers and all,
          which nobody is looking at while photographing a receipt. */}
      {viewfinder && compact ? (
        <View className="absolute inset-0 bg-ground px-4 py-1">
          <InlineCamera onCapture={onCapture} onClose={closeViewfinder} onCameraApp={onCameraApp} />
        </View>
      ) : listening && compact ? (
        <View className="absolute inset-0 bg-ground px-4 py-1">{voicePanel}</View>
      ) : null}
      </View>

      {/* The amount owns a full block now, with the currency it is in on the
          left and — only when that is not the home currency — the rate and what
          it comes to underneath. The currency is INFORMATION, not a control: it
          follows the account, because an account whose rows are in mixed
          currencies could not have a balance at all. */}
      <View className={`mx-4 rounded-lg bg-surface px-4 ${pad} ${gap}`}>
        <View className="flex-row items-center gap-3">
          {/* The currency is INFORMATION, not a control — except on a card,
              where "I paid in euros" is a real thing to say and the card is
              still charged in its own currency. */}
          {canGoAbroad ? (
            <Pressable
              onPress={() => setAbroadSheet(true)}
              hitSlop={10}
              testID="amount-currency"
              accessibilityRole="button"
              accessibilityLabel={`Paid in ${entryCurrency}. Change`}>
              <Text className="text-sm font-medium text-accent">{entryCurrency} ▾</Text>
            </Pressable>
          ) : (
            <Text className="text-sm font-medium text-muted" testID="amount-currency">
              {entryCurrency}
            </Text>
          )}
          <Text
            className={`flex-1 text-right font-light text-ink ${amountText}`}
            numberOfLines={1}
            adjustsFontSizeToFit
            // The calculator's `entry` stays raw; grouping is display only, and
            // must never be parsed back.
            // Announced as it changes, so somebody typing on the keypad with
            // TalkBack hears what the amount has become, not only the key.
            accessibilityLabel={`Amount, ${groupDigits(calc.entry)} ${entryCurrency}`}
            accessibilityLiveRegion="polite"
            testID="amount-display">
            {groupDigits(calc.entry)}
          </Text>
          <Pressable
            onPress={() => setCalc(backspace)}
            hitSlop={12}
            testID="key-backspace"
            accessibilityRole="button"
            accessibilityLabel="Backspace">
            <Text className="text-2xl text-muted">&#9003;</Text>
          </Pressable>
        </View>

        {/* Spent abroad: the rate into the CARD's currency, and what the card
            will actually be charged once its commission is added. */}
        {abroad ? (
          <View className="mt-2 border-t border-line pt-2" testID="abroad-block">
            <View className="flex-row items-center gap-2">
              <Text className="text-xs text-muted">1 {abroad} =</Text>
              <TextInput
                value={abroadRateText}
                onChangeText={setAbroadRateText}
                placeholder="rate"
                placeholderTextColor={palette.muted}
                keyboardType="decimal-pad"
                testID="abroad-rate"
                className="min-w-14 py-0.5 text-sm font-medium text-ink"
              />
              <Text className="flex-1 text-xs text-muted">{currency}</Text>
              <Pressable
                onPress={() => void fetchAbroadRate()}
                disabled={fetchingRate}
                hitSlop={10}
                testID="abroad-rate-fetch"
                accessibilityRole="button"
                accessibilityLabel="Fetch today's rate">
                <Text className={`text-xs ${fetchingRate ? 'text-line' : 'text-accent'}`}>
                  {fetchingRate ? 'fetching…' : 'fetch'}
                </Text>
              </Pressable>
            </View>

            {abroadPreview ? (
              <Text className="mt-1 text-xs text-muted" testID="abroad-preview">
                {money(abroadPreview.settledMinor, currency)}
                {abroadPreview.feeMinor > 0
                  ? ` + ${money(abroadPreview.feeMinor, currency)} fee = ${money(
                      abroadPreview.totalMinor,
                      currency
                    )}`
                  : ''}{' '}
                — estimate, correct it when the statement lands
              </Text>
            ) : rateError ? (
              // A failed fetch SAYS so — the field stays typeable, and a blank
              // with no reason reads as the app having forgotten to try.
              <Text className="mt-1 text-[11px] text-muted" testID="abroad-rate-error">
                {rateError}
              </Text>
            ) : null}
          </View>
        ) : null}

        {/**
         * WHAT WAS HANDED OVER, on a record that already has one.
         *
         * A foreign purchase stores both figures — the euros paid and the
         * pounds that moved the card — and this screen showed only the second.
         * So the one number the user recognises, the one printed on the receipt
         * in their hand, was invisible on the screen whose whole job is
         * checking a record. Read-only: rewriting it means rewriting the
         * commission row beside it, which is a different job.
         */}
        {existing?.originalAmountMinor != null && existing.originalCurrency ? (
          <Text className="mt-2 border-t border-line pt-2 text-xs text-muted" testID="paid-abroad">
            Paid {money(existing.originalAmountMinor, existing.originalCurrency)} at{' '}
            {existing.fxRate} {currency} per {existing.originalCurrency}
          </Text>
        ) : null}

        {foreign ? (
          <View className="mt-2 border-t border-line pt-2">
            <View className="flex-row items-center gap-2">
              <Text className="text-xs text-muted">1 {currency} =</Text>
              <TextInput
                value={rateText}
                onChangeText={(next) => {
                  setRateText(next);
                  // Typed over: the number is the user's now, so stop calling it
                  // the bank's.
                  setRateSource(null);
                }}
                placeholder="rate"
                placeholderTextColor={palette.muted}
                keyboardType="decimal-pad"
                testID="record-rate"
                className="min-w-14 py-0.5 text-sm font-medium text-ink"
              />
              <Text className="flex-1 text-xs text-muted">{homeCurrency}</Text>
              <Pressable
                onPress={onFetchRate}
                disabled={fetchingRate}
                hitSlop={10}
                testID="record-rate-fetch"
                accessibilityRole="button"
                accessibilityLabel="Fetch today's rate">
                <Text className={`text-xs ${fetchingRate ? 'text-line' : 'text-accent'}`}>
                  {fetchingRate ? 'fetching…' : 'fetch'}
                </Text>
              </Pressable>
            </View>

            <View className="mt-1 flex-row items-center justify-between">
              <Text className="text-[11px] text-muted" testID="record-rate-source">
                {rateError ?? rateSource ?? 'rate from your bank statement, or tap fetch'}
              </Text>
              <Text
                className={`text-sm ${homePreview === null ? 'text-line' : 'text-accent'}`}
                testID="record-home-preview">
                {homePreview === null
                  ? 'rate needed'
                  : money(type === 'income' ? homePreview : -homePreview, homeCurrency)}
              </Text>
            </View>
          </View>
        ) : null}
      </View>

      {calc.error || error ? (
        <Text className="mx-4 mb-2 text-sm text-expense" testID="record-error">
          {calc.error ?? error}
        </Text>
      ) : hint ? (
        // Muted, not the expense colour: pressing "next" with nothing typed is
        // the user asking what comes next, not making a mistake.
        <Text className="mx-4 mb-2 text-sm text-muted" testID="record-hint">
          {hint}
        </Text>
      ) : null}

      {/* Delete used to sit here. It now lives behind a long press on the row
          in the records list, alongside Refund and Duplicate — putting a
          destructive action on the same screen as Save meant opening a record
          to CHANGE it in order to REMOVE it, which is a strange way in. */}

      <View className="mx-3">
        <Keypad
          onKey={onKey}
          density={density}
          equalsFace={flowKeyFace(flow)}
          equalsSpoken={flowKeySpoken(flow)}
        />
      </View>

      {/* Surface fill and radius match the account and category pickers, so the
          form reads as one set of controls. The value alone is the label here —
          a date needs no caption to be recognisable as a date. */}
      <View className={`mx-4 mb-1 flex-row gap-3 ${byDensity(density, { regular: 'mt-3', compact: 'mt-2', tight: 'mt-1.5' })}`}>
        <Pressable
          onPress={() => setPicking('date')}
          testID="record-date"
          accessibilityRole="button"
          accessibilityLabel={`Date, ${formatDayLabel(occurredAt)}`}
          className={`flex-1 items-center rounded-lg bg-surface active:opacity-70 ${pad}`}>
          <Text className="text-sm text-ink">{formatDayLabel(occurredAt)}</Text>
        </Pressable>
        <Pressable
          onPress={() => setPicking('time')}
          testID="record-time"
          accessibilityRole="button"
          accessibilityLabel={`Time, ${formatTimeLabel(occurredAt)}`}
          className={`flex-1 items-center rounded-lg bg-surface active:opacity-70 ${pad}`}>
          <Text className="text-sm text-ink">{formatTimeLabel(occurredAt)}</Text>
        </Pressable>
      </View>

      {picking ? (
        <DateTimePicker
          value={occurredAt}
          mode={picking}
          is24Hour={false}
          // The calendar's first column follows Settings › Money, like every
          // other place the app thinks in weeks.
          firstDayOfWeek={weekStart()}
          onValueChange={onPickDateTime}
          onDismiss={() => setPicking(null)}
        />
      ) : null}

      <PickerSheet
        visible={sheet === 'account'}
        title={type === 'transfer' ? 'From account' : 'Account'}
        options={accountOptions}
        selectedId={accountId}
        onSelect={onPickAccount}
        onClose={() => setSheet(null)}
        testID="sheet-account"
      />

      <PickerSheet
        visible={sheet === 'toAccount'}
        title="To account"
        options={toAccountOptions}
        selectedId={toAccountId}
        onSelect={(pickedId) => {
          setToAccountId(pickedId);
          onPickToAccount(pickedId);
          setSheet(null);
        }}
        onClose={() => setSheet(null)}
        testID="sheet-to-account"
      />

      <PickerSheet
        visible={abroadSheet}
        title="Paid in"
        options={[
          {
            id: currency,
            label: `${currency} — no conversion`,
            icon: 'cash',
            detail: 'Card currency',
          },
          ...CURRENCIES.filter((c) => c.code !== currency).map((c) => ({
            id: c.code,
            label: c.name,
            icon: 'plane',
            detail: c.code,
          })),
        ]}
        selectedId={entryCurrency}
        onSelect={(code) => {
          // Back to the card's own currency means this was not a foreign
          // purchase after all — drop the rate with it rather than leaving a
          // stale number to be applied to the next thing typed.
          setAbroad(code === currency ? null : code);
          setAbroadRateText('');
          setAbroadSheet(false);
        }}
        onClose={() => setAbroadSheet(false)}
        testID="sheet-abroad"
      />

      <TagSheet
        visible={tagSheet}
        tags={allTags}
        selectedIds={tagIds}
        onToggle={(id) =>
          setTagIds((current) =>
            current.includes(id) ? current.filter((t) => t !== id) : [...current, id]
          )
        }
        onCreate={(name) => {
          // Created and selected in one action. A tag you made and then had to
          // find in the list would be a picker asking you to confirm what you
          // just typed.
          const tag = ensureTag(db, name);
          setAllTags(listTags(db));
          setTagIds((current) => (current.includes(tag.id) ? current : [...current, tag.id]));
        }}
        onClose={() => setTagSheet(false)}
      />

      <PickerSheet
        visible={sheet === 'category'}
        title="Category"
        options={categoryOptions}
        selectedId={categoryId}
        onSelect={(pickedId) => {
          setCategoryId(pickedId);
          setSheet(null);
        }}
        onClose={() => setSheet(null)}
        testID="sheet-category"
      />
    </View>
  );
}

/**
 * The icon-only form of PickerButton, for short windows.
 *
 * Same testID as the labelled version on purpose: which one renders is a
 * function of the window height, and a flow that had to know the density before
 * it could find the account picker would be testing the layout rather than the
 * app.
 */
function PickerSquare({
  label,
  icon,
  color,
  onPress,
  testID,
}: {
  label: string;
  icon?: string | null;
  color?: string | null;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      className="h-11 w-11 items-center justify-center rounded-lg bg-surface active:opacity-70">
      <View
        className="h-7 w-7 items-center justify-center rounded-full"
        style={{ backgroundColor: color ?? '#6B5B4A' }}>
        <Icon name={icon ?? 'dots'} size={14} color="#FFFFFF" />
      </View>
    </Pressable>
  );
}

function PickerButton({
  label,
  value,
  icon,
  color,
  onPress,
  testID,
}: {
  label: string;
  value?: string;
  icon?: string | null;
  color?: string | null;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      testID={testID}
      accessibilityRole="button"
      className="flex-1 flex-row items-center gap-2 rounded-lg bg-surface px-3 py-3 active:opacity-70">
      <View
        className="h-7 w-7 items-center justify-center rounded-full"
        style={{ backgroundColor: color ?? '#6B5B4A' }}>
        <Icon name={icon ?? 'dots'} size={14} color="#FFFFFF" />
      </View>
      <View className="flex-1">
        <Text className="text-[10px] uppercase tracking-wider text-muted">{label}</Text>
        <Text className={`text-sm ${value ? 'text-ink' : 'text-muted'}`} numberOfLines={1}>
          {value ?? 'Choose'}
        </Text>
      </View>
    </Pressable>
  );
}
