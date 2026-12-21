import { ActivityIndicator, Modal, Pressable, ScrollView, Text, View } from 'react-native';

import { Icon } from '@/components/icon';
import type { BankCapture } from '@/db/schema';
import { useAi } from '@/state/ai';
import { useBankInbox, usePendingState, type PendingState } from '@/state/bank';
import { useMoney } from '@/state/money';
import { SheetPanel } from '@/components/sheet-panel';
import { useTheme } from '@/state/theme';

/**
 * A bank message, shown in the records list before it is a record.
 *
 * THE SAME TREATMENT AS A DUE ROW, deliberately. Grey, in no total, and merged
 * in at render time — a captured message is exactly the same kind of thing as a
 * recurring occurrence: something the app believes happened, waiting for a
 * person to agree. Giving it a screen of its own made it a second inbox to
 * remember to visit.
 *
 * DATED BY THE NOTIFICATION, never by the model. Android stamps the moment the
 * message arrived, to the second, and a bank alert arrives when the money moves.
 * Asking a model to read "13/08/2026" instead invites the one mistake nobody can
 * spot afterwards, because that string is a valid date under two conventions and
 * both look right.
 */
export function BankRow({
  capture,
  currency,
  onPress,
  onLongPress,
}: {
  capture: BankCapture;
  currency: string;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const palette = useTheme();
  const money = useMoney();
  /**
   * PENDING IS THREE STATES. Being read right now — a spinner. In line for the
   * run that is going — an hourglass, and nothing to tap, because it is coming
   * anyway. Or tried and put back after a timeout or a busy model, which nothing
   * will touch again by itself: that one, and only that one, gets the sparkle: the same "read this" as on a receipt. Not
   * `refresh`, which means "repeats" here and is what Android draws for a
   * spinner when animations are off.
   */
  const pending = usePendingState(capture);
  // A key AND Use AI: a sparkle without a key is a button that does nothing.
  const { bank: reads } = useAi();
  const sign = capture.direction === 'in' ? '' : '-';

  /**
   * THE MESSAGE'S OWN WORDS, unless there is something better to show.
   *
   * Once a reading has succeeded the merchant is the useful line and the raw SMS
   * is noise. Before that — still reading, or could not be read — the text IS
   * the information: it is what tells the user which purchase this is, and
   * without it the row is an anonymous grey bar they have to open to identify.
   */
  const subtitle =
    capture.status === 'parsed'
      ? // Filed the way earlier records of the same counterparty were — said
        // here so a category the message alone could not give is explained.
        capture.similarCount
        ? `from ${capture.sender} · like ${capture.similarCount} earlier records`
        : `from ${capture.sender}`
      : capture.body;

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      testID={`bank-${capture.id}`}
      accessibilityRole="button"
      className="flex-row items-center gap-3 px-4 py-3 active:bg-surface">
      {/* Dashed, like a due row: the outline says "not yet real" before any
          colour or wording does. */}
      <View className="h-7 w-7 items-center justify-center rounded-full border border-dashed border-line">
        <Icon name="bank" size={14} color={palette.muted} />
      </View>

      <View className="flex-1">
        <Text className="text-[15px] text-muted" numberOfLines={1}>
          {capture.merchant ?? capture.sender}
        </Text>
        {/* Two lines for the raw message: one truncates a bank's wording right
            where the amount usually is. */}
        <Text
          className="text-xs text-muted opacity-70"
          numberOfLines={capture.status === 'parsed' ? 1 : 2}>
          {subtitle}
        </Text>
      </View>

      {pending === 'reading' ? (
        /* Being read right now. A spinner rather than a dash, because the row
           appears the instant the message lands and the reading takes a network
           round trip — without this it looks like a message with no amount. */
        <ActivityIndicator size="small" color={palette.accent} testID="bank-reading" />
      ) : pending === 'queued' && reads ? (
        <View testID="bank-queued" accessible accessibilityLabel="Waiting to be read">
          <Icon name="hourglass" size={18} color={palette.muted} />
        </View>
      ) : pending !== null && reads ? (
        <Pressable
          onPress={() => useBankInbox.getState().retry(capture.id)}
          hitSlop={12}
          testID="bank-retry"
          accessibilityRole="button"
          accessibilityLabel="Read this message">
          <Icon name="sparkle" size={18} color={palette.accent} />
        </Pressable>
      ) : pending !== null ? (
        /* Nothing will read it, so it is the person's to finish. Words, not a
           button: the whole row already opens it. */
        <Text className="text-[13px] text-accent" testID="bank-fill-in">
          Fill in
        </Text>
      ) : capture.amountMinor === null ? (
        // No amount means the model found nothing usable. A dash rather than a
        // zero: zero is a number, and this is the absence of one.
        <Text className="text-[15px] text-muted opacity-70">—</Text>
      ) : (
        <Text className="text-[15px] text-muted">
          {sign}
          {money(capture.amountMinor, capture.currency || currency)}
        </Text>
      )}
    </Pressable>
  );
}

const PENDING_WORDS: Record<PendingState, string> = {
  reading: 'being read…',
  queued: 'waiting to be read',
  stalled: 'not read yet',
};

/**
 * What a long press offers.
 *
 * THE MESSAGE'S OWN WORDS ARE HERE, and this is the only place they appear.
 * The question being answered is "did it read this right", which cannot be
 * answered from a summary — but it does not need a page either, because a sheet
 * has room for a few lines of text and appears exactly when the question is
 * being asked.
 *
 * Add and Dismiss, and nothing else. Editing is a TAP, which opens the ordinary
 * record screen with the fields filled in.
 */
export function BankActions({
  capture,
  currency,
  onClose,
  quickAdd,
  onAdd,
  onDismiss,
}: {
  capture: BankCapture | null;
  currency: string;
  /**
   * Whether "Add it" can write this message without asking anything — decided
   * by the same rule that does the writing (`needsAPerson`), so the label can
   * never promise a save that then opens a screen instead.
   */
  quickAdd: boolean;
  onClose: () => void;
  onAdd: (capture: BankCapture) => void;
  onDismiss: (capture: BankCapture) => void;
}) {
  const money = useMoney();
  const pending = usePendingState(capture);
  const { bank: reads } = useAi();

  return (
    <Modal visible={capture !== null} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable className="flex-1" onPress={onClose} accessibilityLabel="Dismiss" />

      <SheetPanel
        testID="bank-actions">
        {capture ? (
          <>
            <View className="border-b border-line px-5 py-4">
              <Text className="text-base font-semibold text-ink" numberOfLines={1}>
                {capture.merchant ?? capture.sender}
              </Text>
              <Text className="mb-2 text-xs text-muted">
                {capture.sender} ·{' '}
                {pending !== null
                  ? reads || pending === 'reading'
                    ? PENDING_WORDS[pending]
                    : 'for you to fill in'
                  : capture.amountMinor === null
                    ? 'no amount found'
                    : money(capture.amountMinor, capture.currency || currency)}
              </Text>

              {/* Scrolls rather than truncates. A bank message runs to three or
                  four lines and the amount is as often at the end as the start. */}
              <ScrollView className="max-h-32" testID="bank-actions-body">
                <Text className="text-xs leading-5 text-muted">{capture.body}</Text>
              </ScrollView>

              {(capture.status === 'unreadable' || pending === 'stalled') && capture.error ? (
                <Text className="mt-2 text-xs leading-4 text-expense" testID="bank-actions-error">
                  {capture.error}
                </Text>
              ) : null}
            </View>

            {/* Only offered when there is nothing left to decide. A message with
                no amount, a foreign currency, or cash with nowhere to land
                opens the record screen on the same draft instead. */}
            {quickAdd ? (
              <Action
                icon="records"
                label="Add it"
                hint="Writes the record, dated when the message arrived"
                onPress={() => onAdd(capture)}
                testID="bank-add"
              />
            ) : (
              <Action
                icon="records"
                label="Enter it by hand"
                hint={
                  pending !== null
                    ? 'Opens a record dated when the message arrived'
                    : 'Opens a record with whatever could be read'
                }
                onPress={() => onAdd(capture)}
                testID="bank-add"
              />
            )}
            <Action
              icon="dots"
              label="Not this one"
              hint="Dismisses the message. Nothing is written."
              onPress={() => onDismiss(capture)}
              testID="bank-dismiss"
              danger
            />
          </>
        ) : null}
      </SheetPanel>
    </Modal>
  );
}

function Action({
  icon,
  label,
  hint,
  onPress,
  testID,
  danger = false,
}: {
  icon: 'records' | 'dots';
  label: string;
  hint: string;
  onPress: () => void;
  testID: string;
  danger?: boolean;
}) {
  const palette = useTheme();
  return (
    <Pressable
      onPress={onPress}
      testID={testID}
      accessibilityRole="button"
      className="flex-row items-center gap-3 px-5 py-4 active:bg-surface">
      <Icon name={icon} size={18} color={danger ? palette.expense : palette.ink} />
      <View className="flex-1">
        <Text className={`text-[15px] ${danger ? 'text-expense' : 'text-ink'}`}>{label}</Text>
        <Text className="text-xs text-muted">{hint}</Text>
      </View>
    </Pressable>
  );
}
