import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  ColorPicker,
  Field,
  FormHeader,
  Segmented,
  TextField,
} from '@/components/form';
import { IconPicker } from '@/components/icon-picker';
import { Icon } from '@/components/icon';
import { PickerSheet, type PickerOption } from '@/components/picker-sheet';
import { db } from '@/db/client';
import { createAccount, getAccount, updateAccount } from '@/db/repo/accounts';
import { InvariantError } from '@/db/repo/categories';
import type { Account } from '@/db/schema';
import { parseAmountToMinor } from '@/lib/money';
import { CURRENCIES, currencyName } from '@/lib/currencies';
import { accountBalance } from '@/db/repo/adjust';
import { bpToPercent, hasCardProfile, isLiability, percentToBp } from '@/lib/liability';
import { useSetting } from '@/state/settings';
import { useMoney } from '@/state/money';
import { useSwitchColors, useTheme } from '@/state/theme';

const TYPES: { value: Account['type']; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'bank', label: 'Bank' },
  { value: 'card', label: 'Card' },
  { value: 'savings', label: 'Savings' },
  { value: 'loan', label: 'Loan' },
];

const CURRENCY_OPTIONS: PickerOption[] = CURRENCIES.map((c) => ({
  id: c.code,
  label: c.name,
  icon: 'cash',
  detail: c.code,
}));

export default function AccountScreen() {
  const palette = useTheme();
  const money = useMoney();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id?: string }>();

  const existing = useMemo(() => (id ? getAccount(db, id) : undefined), [id]);

  const [name, setName] = useState(existing?.name ?? '');
  const [type, setType] = useState<Account['type']>(existing?.type ?? 'cash');
  const homeCurrency = useSetting('homeCurrency');
  // A new account almost always uses the home currency; a foreign-currency
  // account is the exception worth typing, not the default worth assuming.
  const [currency, setCurrency] = useState(existing?.currency ?? homeCurrency);
  const [opening, setOpening] = useState(
    existing ? String(existing.openingBalance / 100) : ''
  );
  const [limit, setLimit] = useState(
    existing?.creditLimit ? String(existing.creditLimit / 100) : ''
  );
  const [foreignFee, setForeignFee] = useState(bpToPercent(existing?.foreignFeeBp ?? null));
  const [cashFee, setCashFee] = useState(bpToPercent(existing?.cashFeeBp ?? null));
  const [icon, setIcon] = useState(existing?.icon ?? 'wallet');
  const [color, setColor] = useState(existing?.color ?? '#6B5B4A');
  const [setAside, setSetAside] = useState(existing?.setAside ?? false);
  const switchColors = useSwitchColors();
  const [sheet, setSheet] = useState<'currency' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Re-read after a correction rather than kept in sync by hand: the balance is
  // derived, and a copy of a derived number is a copy that can be wrong.
  const balanceNow = existing ? accountBalance(db, existing.id) : 0;

  // A card is set up with its LIMIT, not a balance. Whatever is already owed
  // arrives through "Update balance" as a dated adjustment — visible in the
  // list, questionable later, deletable. An undated number quietly sitting
  // under the account name is a bad place to keep a debt.
  //
  // CARD, NOT LIABILITY. This form used to gate all of that on `isLiability`,
  // which is also true of a loan — so a loan was offered a credit limit in
  // place of its opening balance, along with two card fees it cannot charge,
  // and its principal had nowhere to go at all. `isLiability` answers "is this
  // balance debt?", which is a different question and is still the right one
  // for the wording at the foot of this screen.
  const card = hasCardProfile(type);
  const liability = isLiability(type);

  const openingMinor = opening.trim() === '' ? 0 : parseAmountToMinor(opening, currency);
  const limitMinor = limit.trim() === '' ? null : parseAmountToMinor(limit, currency);
  const canSave =
    name.trim().length > 0 &&
    currency.trim().length === 3 &&
    (card || openingMinor !== null) &&
    (limit.trim() === '' || limitMinor !== null);

  function onSave() {
    if (!canSave) return;
    try {
      const patch = {
        name,
        type,
        currency: currency.toUpperCase(),
        // A card keeps its opening balance at zero on purpose; see above.
        // Anything else — a loan included — carries whatever was typed, which
        // for a loan is the principal and therefore negative.
        openingBalance: card ? (existing?.openingBalance ?? 0) : (openingMinor ?? 0),
        // Cleared rather than preserved when a card is retyped as something
        // else: a limit and a fee left on a loan would keep being read by the
        // reconcile sheet and the Accounts screen, which have no way to know
        // the field is a leftover.
        creditLimit: card ? (limitMinor === null ? null : Math.abs(limitMinor)) : null,
        foreignFeeBp: card ? percentToBp(foreignFee) : null,
        cashFeeBp: card ? percentToBp(cashFee) : null,
        icon,
        color,
        setAside,
      };
      if (existing) updateAccount(db, existing.id, patch);
      else createAccount(db, patch);
      router.back();
    } catch (e) {
      setError(e instanceof InvariantError ? e.message : 'Could not save this account.');
    }
  }

  return (
    <View
      className="flex-1 bg-ground"
      style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
      testID="account-screen">
      <FormHeader
        title={existing ? 'Edit account' : 'New account'}
        onCancel={() => router.back()}
        onSave={onSave}
        canSave={canSave}
      />

      <ScrollView contentContainerClassName="px-4 pb-8" keyboardShouldPersistTaps="handled">
        <Field label="Name">
          <TextField value={name} onChangeText={setName} placeholder="Cash" testID="account-name" />
        </Field>

        <Field label="Type">
          <Segmented options={TYPES} value={type} onChange={setType} testIDPrefix="acct-type" />
        </Field>

        <View className="flex-row gap-3">
          <View className="flex-1">
            <Field label="Currency">
              {/* A picker, not free text. Typing three letters invites "USDD",
                  "eg" and "£" — and a currency that is not a real ISO code
                  formats as itself and converts against nothing. The same list
                  the settings screen uses. */}
              <Pressable
                onPress={() => setSheet('currency')}
                testID="account-currency"
                accessibilityRole="button"
                accessibilityLabel={`Currency, ${currencyName(currency)}`}
                className="flex-row items-center justify-between rounded-lg bg-surface px-4 py-3 active:bg-raised">
                <Text className="text-base text-ink">{currency}</Text>
                <Icon name="chevron" size={14} color={palette.muted} />
              </Pressable>
            </Field>
          </View>
          <View className="flex-1">
            {card ? (
              <Field label="Credit limit">
                <TextField
                  value={limit}
                  onChangeText={setLimit}
                  placeholder="Optional"
                  keyboardType="numeric"
                  testID="account-limit"
                />
              </Field>
            ) : (
              <Field label="Opening balance">
                <TextField
                  value={opening}
                  onChangeText={setOpening}
                  // A loan starts owing money, and money owed is negative in
                  // the ledger like every other outflow — so the placeholder
                  // says so rather than leaving someone to type a principal as
                  // a positive and read "in credit" back.
                  placeholder={liability ? 'e.g. -250000' : '0'}
                  keyboardType="numeric"
                  testID="account-opening"
                />
              </Field>
            )}
          </View>
        </View>

        {/* Per-card, never global. A card with these left empty behaves exactly
            like any other account — which is the point: one bank's rules baked
            into the app is a rule every other card has to be excused from.
            A LOAN HAS NEITHER of these: it charges no foreign-transaction
            commission and no cash-advance fee. */}
        {card ? (
          <View className="flex-row gap-3">
            <View className="flex-1">
              <Field label="Foreign fee %">
                <TextField
                  value={foreignFee}
                  onChangeText={setForeignFee}
                  placeholder="e.g. 3"
                  keyboardType="numeric"
                  testID="account-foreign-fee"
                />
              </Field>
            </View>
            <View className="flex-1">
              <Field label="Cash fee %">
                <TextField
                  value={cashFee}
                  onChangeText={setCashFee}
                  placeholder="e.g. 5"
                  keyboardType="numeric"
                  testID="account-cash-fee"
                />
              </Field>
            </View>
          </View>
        ) : null}

        {/* SET ASIDE: an emergency fund, put away on purpose. Worded as what
            the switch DOES ("count as available") rather than as a kind of account —
            a savings account used for everyday money stays on, and only money
            somebody has decided not to live on comes off. */}
        <View className="mb-4 flex-row items-center gap-3 rounded-lg bg-surface px-4 py-3">
          <View className="flex-1">
            <Text className="text-base text-ink">Count as available</Text>
            <Text className="text-xs leading-4 text-muted">
              {setAside
                ? 'Set aside: its balance is not counted as available, and it is off the record screen’s account list. Its records still count as income and expense.'
                : 'Turn off for money you have put away, like an emergency fund, so Available shows only what you can spend.'}
            </Text>
          </View>
          <Switch
            value={!setAside}
            onValueChange={(on) => setSetAside(!on)}
            testID="account-count-in-now"
            accessibilityLabel="Count as available"
            {...switchColors}
          />
        </View>

        <Field label="Colour">
          <ColorPicker value={color} onChange={setColor} />
        </Field>

        <Field label="Icon">
          <IconPicker kind="account" name={name} value={icon} color={color} onChange={setIcon} />
        </Field>

        {error ? (
          <Text className="mb-4 text-sm text-expense" testID="account-error">
            {error}
          </Text>
        ) : null}

        {/* THIS FORM ONLY EDITS. Correcting the balance, putting the account
            away and deleting it all used to live under here, which meant
            opening a thing to change it in order to remove it — and put Delete
            directly beneath Save. They are on the long press now, beside the
            records they affect, exactly as a record's own actions are. */}
        {existing ? (
          <Text className="mt-3 text-xs leading-5 text-muted">
            {liability
              ? `Currently ${money(Math.abs(balanceNow), existing.currency)} ${
                  balanceNow <= 0 ? 'owed' : 'in credit'
                }, from every record on this card. Hold it in the Accounts list to correct it.`
              : `Current balance ${money(
                  existing.openingBalance,
                  existing.currency
                )} opening, plus every record on this account.`}
          </Text>
        ) : null}
      </ScrollView>

      <PickerSheet
        visible={sheet === 'currency'}
        title="Account currency"
        options={CURRENCY_OPTIONS}
        selectedId={currency}
        onSelect={(code) => {
          setCurrency(code);
          setSheet(null);
        }}
        onClose={() => setSheet(null)}
        testID="sheet-account-currency"
      />

    </View>
  );
}
