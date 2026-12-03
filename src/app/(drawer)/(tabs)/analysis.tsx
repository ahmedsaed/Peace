import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';

import { Donut } from '@/components/donut';
import { Icon } from '@/components/icon';
import { ChartPager, PaceSlide, WeekdaySlide } from '@/components/insight-slides';
import { EmptyState, MonthHeader, Screen } from '@/components/screen';
import { db } from '@/db/client';
import {
  cashFlow,
  cashFlowPeak,
  categoryBreakdown,
  dailyHistory,
  type Breakdown,
  type CashFlowPoint,
} from '@/db/repo/analysis';
import { broughtForward, runningTotals } from '@/db/repo/carry';
import { hasAnyRecords } from '@/db/repo/records';
import { tagBreakdown, type TagTotal } from '@/db/repo/tags';
import type { CategoryKind } from '@/db/repo/spend';
import { mixHex, rankSlices, rankSubs, type RankedSlice, type RankedSub } from '@/lib/analysis';
import { testIdSlug as slug } from '@/lib/id';
import {
  pace as paceOf,
  todayIndex,
  weekdayAverages,
  type Pace,
  type WeekdayAverage,
} from '@/lib/insights';
import { ringSize } from '@/lib/layout';
import { parsePeriod, type Period } from '@/lib/period';
import { usePeriodState, usePeriodLabel } from '@/state/period';
import { resolveWeekStart, useSetting } from '@/state/settings';
import { useMoney, type Money } from '@/state/money';
import { useTheme } from '@/state/theme';

const EMPTY: Breakdown = {
  slices: [],
  totalMinor: 0,
  uncategorisedMinor: 0,
  refundedMinor: 0,
  unvaluedCount: 0,
};

/** How many months of history the cash-flow strip shows. */
const CASH_FLOW_MONTHS = 6;

export default function AnalysisScreen() {
  const palette = useTheme();
  const viewport = useWindowDimensions();
  const ring = ringSize(viewport.width, viewport.height);
  const periodLabel = usePeriodLabel();
  const router = useRouter();
  const money = useMoney();
  const homeCurrency = useSetting('homeCurrency');
  const carryOver = useSetting('carryOver');
  // Read here so a change to either repaints the slides: the arithmetic reads
  // module state the React Compiler cannot see (see `usePeriodLabel`).
  const monthStartDay = useSetting('monthStartDay');
  const weekStart = resolveWeekStart(useSetting('weekStart'));
  const [period, setPeriod] = usePeriodState();
  const [kind, setKind] = useState<CategoryKind>('expense');
  const [breakdown, setBreakdown] = useState<Breakdown>(EMPTY);
  const [flow, setFlow] = useState<CashFlowPoint[]>([]);
  const [flowOpening, setFlowOpening] = useState(0);
  const [tagTotals, setTagTotals] = useState<TagTotal[]>([]);
  const [pace, setPace] = useState<Pace | null>(null);
  const [weekdays, setWeekdays] = useState<{
    averages: WeekdayAverage[];
    days: number;
  }>({
    averages: [],
    days: 0,
  });
  /**
   * Narrow every figure on this screen to one tag.
   *
   * WHAT MAKES TAGS SAFE HERE. A ring OF tags cannot be drawn honestly — they
   * overlap and most records carry none, so the slices would both double-count
   * each other and leave a remainder — but a ring of CATEGORIES within a tag
   * sums to exactly 100% like any other, because categories stay exclusive
   * inside any subset of the ledger. "Where did the kitchen money go" is a
   * category question asked of fewer rows.
   */
  const [tagId, setTagId] = useState<string | null>(null);

  const refresh = useCallback(() => {
    setBreakdown(categoryBreakdown(db, period, kind, homeCurrency, tagId));
    setTagTotals(tagBreakdown(db, period, kind, homeCurrency));
    // The slides beside the ring answer to the same month, side and tag.
    const { daily, previous } = dailyHistory(db, period, kind, homeCurrency, tagId);
    const today = todayIndex(period);
    setPace(paceOf(daily, previous, today));
    setWeekdays({
      averages: weekdayAverages(daily, period, today, weekStart),
      days: today + 1,
    });
    const points = cashFlow(db, period, {
      months: CASH_FLOW_MONTHS,
      homeCurrency,
    });
    setFlow(points);
    // The strip starts at its OLDEST month, not at the month being viewed —
    // taking the carry for `period` would start the line at today's position and
    // then add the same months again on top of it.
    setFlowOpening(
      carryOver && points.length > 0
        ? broughtForward(db, points[0].period, homeCurrency).amountMinor
        : 0
    );
    // monthStartDay is read by every query here through module state the lint
    // cannot see; moving it must refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, kind, homeCurrency, carryOver, tagId, weekStart, monthStartDay]);

  // On focus rather than on mount: every number here moves when a record is
  // logged, and returning from the record screen has to show that.
  useFocusEffect(refresh);

  // EVERY category, never folded into an "Other": the list is the only place
  // a small category's name appears at all, and a thin wedge is still a true
  // one. Penny's smaller charts keep the fold.
  const ranked = rankSlices(breakdown.slices, { maxSlices: Infinity });
  const nothing = breakdown.totalMinor === 0;
  const filteredTo = tagTotals.find((t) => t.id === tagId)?.name ?? null;

  return (
    <Screen testID="analysis-screen">
      <MonthHeader period={period} onChange={setPeriod} />

      <ScrollView contentContainerClassName="pb-10">
        <KindSwitch kind={kind} onChange={setKind} />

        {nothing && !filteredTo && !hasAnyRecords(db) ? (
          kind === 'expense' ? (
            <EmptyState
              teach
              icon="analysis"
              title="Where your money goes"
              hint="Once you have logged a few expenses, this ranks them by category: each one's share of the month, and how the month compares with the ones before it."
              action={{
                label: 'Log an expense',
                onPress: () => router.push('/record'),
                testID: 'empty-analysis-action',
              }}
              testID="empty-analysis"
            />
          ) : (
            <EmptyState
              teach
              icon="analysis"
              title="Where your money comes from"
              hint="Log your salary and anything else that comes in, and this shows what each source adds up to."
              action={{
                label: 'Log income',
                onPress: () =>
                  router.push({
                    pathname: '/record',
                    params: { startAs: 'income' },
                  }),
                testID: 'empty-analysis-income-action',
              }}
              testID="empty-analysis-income"
            />
          )
        ) : nothing ? (
          <EmptyState
            icon="analysis"
            title={
              filteredTo
                ? `Nothing tagged ${filteredTo} in ${periodLabel(period)}`
                : `No ${kind === 'expense' ? 'spending' : 'income'} in ${periodLabel(period)}`
            }
            hint={
              filteredTo
                ? 'Tap the tag below to see the whole month again.'
                : 'Log a record, or step back a month.'
            }
          />
        ) : (
          <>
            <ChartPager
              height={ring + 8}
              slides={[
                {
                  key: 'categories',
                  label: 'Categories',
                  render: () => (
                    <View className="items-center">
                      <Donut
                        // A touched wedge belongs to the figures it was touched on: a
                        // new month, side or tag starts with nothing selected.
                        key={`${period}:${kind}:${tagId ?? ''}`}
                        slices={ranked}
                        size={ring}
                        thickness={Math.round(ring * 0.14)}
                        ground={palette.ground}
                        testID="analysis-donut">
                        {/* THE NAME OF WHAT IS BEING SHOWN, when it is not the whole
                        month. The tag row that set this is far below and usually
                        scrolled off, so without this the ring silently means
                        something narrower than the header above it says — copy tied
                        to a computed value belongs beside the value. */}
                        <Text
                          className="text-[10px] uppercase tracking-widest text-muted"
                          numberOfLines={1}
                          testID="analysis-scope">
                          {filteredTo ?? (kind === 'expense' ? 'Spent' : 'Earned')}
                        </Text>
                        <Text
                          className="text-center text-2xl font-semibold text-ink"
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          testID="analysis-total">
                          {money(breakdown.totalMinor, homeCurrency)}
                        </Text>
                      </Donut>
                    </View>
                  ),
                },
                {
                  key: 'pace',
                  label: 'Pace',
                  render: (width) => (
                    <PaceSlide
                      pace={pace}
                      scope={filteredTo}
                      kind={kind}
                      period={period}
                      homeCurrency={homeCurrency}
                      width={width}
                      height={ring}
                    />
                  ),
                },
                {
                  key: 'weekdays',
                  label: 'Weekdays',
                  render: () => (
                    <WeekdaySlide
                      // A bar picked on one month means nothing on the next.
                      key={`${period}:${kind}:${tagId ?? ''}`}
                      scope={filteredTo}
                      averages={weekdays.averages}
                      daysCounted={weekdays.days}
                      kind={kind}
                      homeCurrency={homeCurrency}
                      height={ring}
                    />
                  ),
                },
              ]}
            />

            <View className="mt-4">
              {ranked.map((slice) => (
                <View key={slice.id}>
                  <SliceRow
                    slice={slice}
                    kind={kind}
                    homeCurrency={homeCurrency}
                    totalMinor={breakdown.totalMinor}
                  />
                  {rankSubs(slice).map((sub) => (
                    <SubRow
                      key={sub.id}
                      sub={sub}
                      parent={slice}
                      kind={kind}
                      homeCurrency={homeCurrency}
                      ground={palette.ground}
                    />
                  ))}
                </View>
              ))}
            </View>
          </>
        )}

        <TagTotals
          totals={tagTotals}
          selectedId={tagId}
          kind={kind}
          homeCurrency={homeCurrency}
          onSelect={(id) => setTagId((current) => (current === id ? null : id))}
        />

        <Footnotes breakdown={breakdown} kind={kind} homeCurrency={homeCurrency} />

        <CashFlow
          points={flow}
          homeCurrency={homeCurrency}
          current={period}
          carryOver={carryOver}
          startingMinor={flowOpening}
        />
      </ScrollView>
    </Screen>
  );
}

/**
 * Expense or income.
 *
 * Both sides get the same chart rather than expense getting a chart and income
 * getting a number. "Where did it all come from" is a real question for anyone
 * with more than one source, and the reference app answers it too.
 */
function KindSwitch({
  kind,
  onChange,
}: {
  kind: CategoryKind;
  onChange: (next: CategoryKind) => void;
}) {
  return (
    <View className="mx-4 mt-3 flex-row rounded-lg bg-surface p-1">
      {(['expense', 'income'] as const).map((value) => (
        <Pressable
          key={value}
          onPress={() => onChange(value)}
          testID={`analysis-kind-${value}`}
          accessibilityRole="button"
          accessibilityState={{ selected: kind === value }}
          className={`flex-1 items-center rounded-md py-2 ${kind === value ? 'bg-raised' : ''}`}>
          <Text
            className={`text-sm ${
              kind === value ? 'font-semibold text-accent' : 'text-muted'
            }`}>
            {value === 'expense' ? 'Expense' : 'Income'}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * One ranked row: colour, name, share, amount, and a bar.
 *
 * The bar is scaled against the LARGEST slice, not against the total. Scaled
 * against the total, a month split nineteen ways would render nineteen bars
 * that are all a few pixels long and tell you nothing — the percentage already
 * carries the share of the whole.
 */
function SliceRow({
  slice,
  kind,
  homeCurrency,
  totalMinor,
}: {
  slice: RankedSlice;
  kind: CategoryKind;
  homeCurrency: string;
  totalMinor: number;
}) {
  const money = useMoney();
  const id = slug(slice.id);
  // `percent` is already the share of the total; this is only the bar's length.
  const fraction = totalMinor > 0 ? slice.amountMinor / totalMinor : 0;

  return (
    // ONE stop for TalkBack, not three: read apart, "Food", "$256.00" and
    // "37.1%" are fragments that only make sense in the order a sighted person
    // takes them in at a glance.
    <View
      className="border-b border-line px-4 py-2.5"
      testID={`analysis-row-${id}`}
      accessible
      accessibilityLabel={`${slice.label}, ${money(slice.amountMinor, homeCurrency)}, ${slice.percent.toFixed(1)} percent`}>
      <View className="flex-row items-center gap-3">
        <View
          className="h-8 w-8 items-center justify-center rounded-full"
          style={{ backgroundColor: slice.color }}>
          <Icon name={slice.icon ?? 'dots'} size={15} color="#FFFFFF" />
        </View>

        <Text className="flex-1 text-base text-ink" numberOfLines={1}>
          {slice.label}
        </Text>

        <View className="items-end">
          <Text
            className={`text-sm font-semibold ${
              kind === 'expense' ? 'text-expense' : 'text-income'
            }`}
            testID={`analysis-amount-${id}`}>
            {money(slice.amountMinor, homeCurrency)}
          </Text>
          <Text className="text-[11px] text-muted" testID={`analysis-percent-${id}`}>
            {slice.percent.toFixed(1)}%
          </Text>
        </View>
      </View>

      <View className="mt-2 h-1 overflow-hidden rounded-full bg-line">
        <View
          className="h-full rounded-full"
          style={{ width: `${fraction * 100}%`, backgroundColor: slice.color }}
        />
      </View>
    </View>
  );
}

/**
 * One line of a parent's breakdown, indented under it.
 *
 * The dot is the line's colour in the OUTER ring — a tint of the parent — so
 * the list is the ring's legend. Its bar is scaled against the parent, the
 * whole it is a part of. A line that nets as money returned shows the amount
 * and says "refund" where a share would be, and has no bar: it is not in the
 * ring, and a bar would be a length for a negative.
 */
function SubRow({
  sub,
  parent,
  kind,
  homeCurrency,
  ground,
}: {
  sub: RankedSub;
  parent: RankedSlice;
  kind: CategoryKind;
  homeCurrency: string;
  ground: string;
}) {
  const money = useMoney();
  const id = slug(sub.id);
  const refund = sub.amountMinor < 0;
  const amount = money(Math.abs(sub.amountMinor), homeCurrency);
  const fraction = !refund && parent.amountMinor > 0 ? sub.amountMinor / parent.amountMinor : 0;

  return (
    <View
      className="border-b border-line py-2 pl-14 pr-4"
      testID={`analysis-sub-${id}`}
      accessible
      accessibilityLabel={
        refund
          ? `${sub.label}, ${amount} refunded`
          : sub.percent === null
            ? `${sub.label}, ${amount}`
            : `${sub.label}, ${amount}, ${sub.percent.toFixed(1)} percent`
      }>
      <View className="flex-row items-center gap-3">
        <View
          className="h-2.5 w-2.5 rounded-full"
          style={{
            backgroundColor: refund ? 'transparent' : mixHex(sub.color, ground, sub.tint),
          }}
        />
        <Text className="flex-1 text-sm text-ink" numberOfLines={1}>
          {sub.label}
        </Text>
        <Text
          className={`text-sm ${refund ? 'text-income' : kind === 'expense' ? 'text-expense' : 'text-income'}`}
          testID={`analysis-sub-amount-${id}`}>
          {refund ? `+${amount}` : amount}
        </Text>
        <Text
          className="w-12 text-right text-[11px] text-muted"
          testID={`analysis-sub-percent-${id}`}>
          {refund ? 'refund' : sub.percent === null ? '' : `${sub.percent.toFixed(1)}%`}
        </Text>
      </View>

      {fraction > 0 ? (
        <View className="ml-[22px] mt-1.5 h-0.5 overflow-hidden rounded-full bg-line">
          <View
            className="h-full rounded-full"
            style={{
              width: `${Math.min(1, fraction) * 100}%`,
              backgroundColor: mixHex(sub.color, ground, sub.tint),
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Income against spending, month by month.
 *
 * This is the part the month navigator cannot show: whether a month was
 * unusual. A single month's totals are only meaningful next to the ones either
 * side of them.
 */
function CashFlow({
  points,
  homeCurrency,
  current,
  carryOver,
  startingMinor,
}: {
  points: CashFlowPoint[];
  homeCurrency: string;
  current: Period;
  carryOver: boolean;
  startingMinor: number;
}) {
  const palette = useTheme();
  const money = useMoney();
  const periodLabel = usePeriodLabel();
  const peak = cashFlowPeak(points);
  const running = runningTotals(
    startingMinor,
    // "Now" month by month, so the line ends on the Records header's figure.
    points.map((p) => p.positionMinor)
  );
  const runningEnd = running.length > 0 ? running[running.length - 1] : startingMinor;
  if (peak === 0) return null;

  return (
    <View className="mt-6 px-4" testID="analysis-cashflow">
      <Text className="mb-1 text-xs font-semibold text-muted">Last {points.length} months</Text>
      <Text className="mb-3 text-[11px] text-muted opacity-70">
        Income above, spending below. Transfers are excluded from both.
      </Text>

      {/* No gap between columns, so the axis below reads as one continuous
          line rather than a dashed one. The bars are a fixed width and centred
          instead — a bar as wide as its column is a block, not a bar. */}
      <View className="flex-row items-end justify-between">
        {points.map((point) => {
          const { month } = parsePeriod(point.period);
          const isCurrent = point.period === current;
          return (
            // A bar is a height, which a screen reader cannot see. Each month
            // is read as one sentence carrying the amounts the heights stand
            // for — through `money`, so a hidden ledger stays hidden here too.
            <View
              key={point.period}
              className="flex-1 items-center"
              accessible
              accessibilityLabel={`${periodLabel(point.period)}: income ${money(
                point.incomeMinor,
                homeCurrency
              )}, spending ${money(point.expenseMinor, homeCurrency)}`}>
              {/* Both halves are scaled to the same peak, or they would be in
                  different units and the comparison would be a lie. */}
              <View style={{ height: BAR_MAX }} className="w-full items-center justify-end">
                <View
                  className="rounded-t-sm"
                  style={{
                    height: barHeight(point.incomeMinor, peak),
                    width: BAR_WIDTH,
                    backgroundColor: palette.income,
                  }}
                  testID={`cashflow-income-${point.period}`}
                />
              </View>

              {/* The zero axis. Without it a month with nothing in it renders as
                  blank space and the chart reads as broken rather than as
                  empty — which is exactly what an unused month looks like. */}
              <View className="h-px w-full bg-line" />

              <View style={{ height: BAR_MAX }} className="w-full items-center">
                <View
                  className="rounded-b-sm"
                  style={{
                    height: barHeight(point.expenseMinor, peak),
                    width: BAR_WIDTH,
                    backgroundColor: palette.expense,
                  }}
                  testID={`cashflow-expense-${point.period}`}
                />
              </View>

              <Text
                className={`mt-1 text-[10px] ${
                  isCurrent ? 'font-semibold text-ink' : 'text-muted'
                }`}>
                {MONTH_INITIALS[month - 1]}
              </Text>
            </View>
          );
        })}
      </View>

      {/* The running position across the same months.
          The bars answer "was this month unusual"; this answers "am I actually
          accumulating anything", which is the question underneath it. Only
          shown with carry-over on, because without a starting figure a running
          total would begin at zero and be a different, wronger number. */}
      {carryOver ? (
        <View className="mt-3 flex-row items-baseline justify-between">
          <Text className="text-[11px] text-muted">
            Started {money(startingMinor, homeCurrency)}
          </Text>
          <Text
            className={`text-xs font-semibold ${
              runningEnd < 0 ? 'text-expense' : 'text-ink'
            }`}
            testID="analysis-running-end">
            {money(runningEnd, homeCurrency)} now
          </Text>
        </View>
      ) : null}

      <Text className="mt-3 text-[11px] text-muted" testID="analysis-cashflow-net">
        {netSentence(points, homeCurrency, money)}
      </Text>
    </View>
  );
}

const MONTH_INITIALS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

/** Tallest a bar can be, in points. Half the strip's height, one for each side. */
const BAR_MAX = 52;
const BAR_WIDTH = 16;

/**
 * A bar's height in points.
 *
 * Zero stays zero — an empty month must look empty. Anything else gets at least
 * two points, because a month with a small amount in it and a month with
 * nothing in it are different facts, and at this scale honest arithmetic would
 * round the first one away to a bar you cannot see.
 */
function barHeight(valueMinor: number, peakMinor: number): number {
  if (valueMinor <= 0 || peakMinor <= 0) return 0;
  return Math.max(2, (valueMinor / peakMinor) * BAR_MAX);
}

function netSentence(points: CashFlowPoint[], homeCurrency: string, money: Money): string {
  const net = points.reduce((sum, p) => sum + p.netMinor, 0);
  const span = points.length;
  if (net === 0) return `Level across ${span} months.`;
  return net > 0
    ? `${money(net, homeCurrency)} kept across ${span} months.`
    : `${money(Math.abs(net), homeCurrency)} more spent than earned across ${span} months.`;
}

/**
 * What the chart is NOT counting.
 *
 * A donut is a claim to account for a whole. Anything left out of it has to be
 * said out loud, or this screen quietly disagrees with the records list and
 * nothing on either says why.
 */
function Footnotes({
  breakdown,
  kind,
  homeCurrency,
}: {
  breakdown: Breakdown;
  kind: CategoryKind;
  homeCurrency: string;
}) {
  const money = useMoney();
  if (
    breakdown.uncategorisedMinor === 0 &&
    breakdown.refundedMinor === 0 &&
    breakdown.unvaluedCount === 0
  )
    return null;

  return (
    <View className="mt-3 gap-1 px-4">
      {breakdown.uncategorisedMinor > 0 ? (
        <Text className="text-[11px] text-muted" testID="analysis-uncategorised">
          {money(breakdown.uncategorisedMinor, homeCurrency)} of{' '}
          {kind === 'expense' ? 'spending' : 'income'} has no category and is not in the chart
        </Text>
      ) : null}
      {breakdown.refundedMinor > 0 ? (
        <Text className="text-[11px] text-muted" testID="analysis-refunded">
          {money(breakdown.refundedMinor, homeCurrency)} more came back in refunds than was spent in
          their categories, and is not in the chart
        </Text>
      ) : null}
      {breakdown.unvaluedCount > 0 ? (
        <Text className="text-[11px] text-muted" testID="analysis-unvalued">
          {breakdown.unvaluedCount === 1 ? '1 record is' : `${breakdown.unvaluedCount} records are`}{' '}
          not counted — no {homeCurrency} value
        </Text>
      ) : null}
    </View>
  );
}

/**
 * What each tag came to, as a ranked LIST and never as a ring.
 *
 * Tags overlap and most records carry none, so slices of them would
 * double-count each other and still leave a remainder nothing accounts for — a
 * legend that does not add to 100 reads as a bug on a screen whose whole job is
 * accounting for money, which is the rule `sharePercents` exists to keep. So:
 * amounts and counts, no percentages, no geometry.
 *
 * Tapping one filters the ring ABOVE instead, which is the honest way to see a
 * tag as a chart — within a tag, categories are still exclusive and still sum
 * to exactly 100%.
 */
function TagTotals({
  totals,
  selectedId,
  kind,
  homeCurrency,
  onSelect,
}: {
  totals: TagTotal[];
  selectedId: string | null;
  kind: CategoryKind;
  homeCurrency: string;
  onSelect: (id: string) => void;
}) {
  const palette = useTheme();
  const money = useMoney();
  if (totals.length === 0) return null;

  return (
    <View className="mt-6" testID="analysis-tags">
      <Text className="px-4 pb-1 text-[10px] uppercase tracking-widest text-muted">
        By tag
      </Text>
      {/* Said once, here, rather than left for someone to work out from a total
          that does not match the ring: a record can carry two tags, so these
          figures overlap each other and do not add up to the month. */}
      <Text className="px-4 pb-2 text-[11px] text-muted">
        {selectedId
          ? 'Showing one tag. Tap it again for the whole month.'
          : 'Tags can overlap, so these do not add up to the month. Tap one to filter.'}
      </Text>
      {totals.map((tag) => {
        const selected = tag.id === selectedId;
        return (
          <Pressable
            key={tag.id}
            onPress={() => onSelect(tag.id)}
            testID={`analysis-tag-${slug(tag.name)}`}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            className={`flex-row items-center gap-3 border-b border-line px-4 py-2.5 active:bg-surface ${
              selected ? 'bg-surface' : ''
            }`}>
            <Icon name="label" size={16} color={selected ? palette.accent : palette.muted} />
            <View className="flex-1">
              <Text
                className={`text-sm text-ink ${selected ? 'font-semibold' : ''}`}
                numberOfLines={1}>
                {tag.name}
              </Text>
              <Text className="text-[11px] text-muted">
                {tag.recordCount === 1 ? '1 record' : `${tag.recordCount} records`}
              </Text>
            </View>
            <Text
              className={`text-sm font-semibold ${
                kind === 'expense' ? 'text-expense' : 'text-income'
              }`}
              testID={`analysis-tag-amount-${slug(tag.name)}`}>
              {money(tag.amountMinor, homeCurrency)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
