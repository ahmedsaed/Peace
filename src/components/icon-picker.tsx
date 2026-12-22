import { useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  SectionList,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/icon';
import { SheetPanel } from '@/components/sheet-panel';
import { ICON_COUNT, ICON_SET, iconLabel, searchIcons, SUGGESTED, suggestedIcons } from '@/lib/icon-search';
import { CONTENT_MAX_WIDTH, useKeyboardHeight } from '@/lib/layout';
import { useTheme } from '@/state/theme';

/** In dp, not a class: the sheet divides its width by it, and `h-11` is not 44dp. */
const TILE = 44;
const PER_ROW = SUGGESTED / 2;

function IconTile({
  slug,
  color,
  selected,
  onPress,
  testID,
}: {
  slug: string;
  color: string;
  selected: boolean;
  onPress: () => void;
  testID: string;
}) {
  const palette = useTheme();
  return (
    <Pressable
      onPress={onPress}
      testID={testID}
      accessibilityRole="radio"
      accessibilityLabel={iconLabel(slug)}
      accessibilityState={{ selected }}
      className={`items-center justify-center rounded-full ${
        selected ? 'border-2 border-ink' : ''
      }`}
      style={{ width: TILE, height: TILE, backgroundColor: selected ? color : palette.surface }}>
      <Icon name={slug} size={20} color={selected ? '#FFFFFF' : palette.muted} />
    </Pressable>
  );
}

/**
 * The icon of a category or an account: two rows of likely ones, and all of
 * them behind a button.
 *
 * The whole set used to be laid out here, because a strip that scrolled hid most
 * of it. With hundreds that is a wall, so the button says how many there are.
 */
export function IconPicker({
  kind,
  name,
  value,
  color,
  onChange,
}: {
  kind: 'category' | 'account';
  /** What it is being called, which is the best clue to what it should wear. */
  name: string;
  value: string;
  color: string;
  onChange: (next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // Leads the row. Moved only by the SHEET: following every tap would shuffle
  // the row under the finger that is choosing from it.
  const [lead, setLead] = useState(value);
  const suggested = suggestedIcons(kind, name, lead);
  // Typing changes the suggestions, and must not make the chosen one vanish.
  const shown = suggested.includes(value) ? suggested : [value, ...suggested.slice(0, -1)];

  return (
    <View>
      <View className="gap-3" testID="icon-suggestions">
        {[shown.slice(0, PER_ROW), shown.slice(PER_ROW)].map((row, i) => (
          <View key={i} className="flex-row justify-between">
            {row.map((slug) => (
              <IconTile
                key={slug}
                slug={slug}
                color={color}
                selected={value === slug}
                onPress={() => onChange(slug)}
                testID={`icon-${slug}`}
              />
            ))}
          </View>
        ))}
      </View>
      <Pressable
        onPress={() => setOpen(true)}
        testID="icon-all"
        accessibilityRole="button"
        className="mt-3 flex-row items-center justify-center gap-2 rounded-lg bg-surface py-3 active:opacity-70">
        <Text className="text-sm font-medium text-accent">All {ICON_COUNT} icons</Text>
      </Pressable>

      {open ? (
        <IconSheet
          value={value}
          color={color}
          onPick={(slug) => {
            onChange(slug);
            setLead(slug);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </View>
  );
}

const PADDING = 20;
const GAP = 12;

/** Every icon, by group, with a search. Mounted only while open: it is hundreds of drawings. */
function IconSheet({
  value,
  color,
  onPick,
  onClose,
}: {
  value: string;
  color: string;
  onPick: (slug: string) => void;
  onClose: () => void;
}) {
  const palette = useTheme();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const keyboard = useKeyboardHeight();
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<string | null>(null);

  const width = Math.min(window.width, CONTENT_MAX_WIDTH) - PADDING * 2;
  const columns = Math.max(1, Math.floor((width + GAP) / (TILE + GAP)));
  // What is left over is shared out, so the rows reach both edges.
  const gap = columns > 1 ? (width - columns * TILE) / (columns - 1) : 0;

  // Rows, not tiles, are what the list recycles.
  const sections = useMemo(
    () =>
      searchIcons(query, group).map((found) => {
        const rows: string[][] = [];
        found.icons.forEach((icon, i) => {
          if (i % columns === 0) rows.push([]);
          rows[rows.length - 1].push(icon.slug);
        });
        return { title: found.name, data: rows };
      }),
    [query, group, columns]
  );

  // A set height: the sheet must not jump about as a search narrows it. Above
  // the keyboard it takes what is left, which in split-screen is not much.
  const height = Math.min(window.height * 0.8, window.height - keyboard - insets.top - insets.bottom);
  // Split-screen with the keyboard up: the field and one row of answers fit, and
  // nothing else does.
  const tight = keyboard > 0 && height < 300;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable className="flex-1" onPress={onClose} accessibilityLabel="Dismiss" />
      <SheetPanel lift={keyboard} pad={0} style={{ height }} testID="icon-sheet">
        <View className={`border-b border-line ${tight ? 'pb-2' : 'pb-3 pt-5'}`}>
          {tight ? null : (
            <View className="flex-row items-center gap-3 px-5">
              <Text className="flex-1 text-base font-semibold text-ink">Icons</Text>
              <Pressable onPress={onClose} testID="icon-sheet-close" accessibilityRole="button" hitSlop={12}>
                <Text className="text-sm font-semibold text-accent">Close</Text>
              </Pressable>
            </View>
          )}
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search: coffee, gym, dentist"
            placeholderTextColor={palette.muted}
            autoCapitalize="none"
            autoCorrect={false}
            testID="icon-search"
            className="mx-5 mt-3 rounded-lg bg-raised px-3 py-2.5 text-sm text-ink"
          />
          {tight ? null : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              className="mt-3"
              contentContainerStyle={{ paddingHorizontal: PADDING, gap: 8 }}>
              {[null, ...ICON_SET.map((g) => g.name)].map((entry) => {
                const on = entry === group;
                return (
                  <Pressable
                    key={entry ?? 'all'}
                    onPress={() => setGroup(entry)}
                    testID={`icon-group-${(entry ?? 'all').toLowerCase().replace(/[^a-z]+/g, '-')}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    className={`rounded-full px-3 py-1.5 ${on ? 'bg-accent' : 'bg-surface'}`}>
                    <Text className={`text-xs font-medium ${on ? 'text-accent-ink' : 'text-muted'}`}>
                      {entry ?? 'All'}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </View>

        <SectionList
          sections={sections}
          keyExtractor={(row) => row[0]}
          keyboardShouldPersistTaps="handled"
          stickySectionHeadersEnabled={false}
          contentContainerStyle={{ paddingHorizontal: PADDING, paddingBottom: 24 }}
          renderSectionHeader={({ section }) => (
            <Text
              className={`text-xs font-medium text-muted ${tight ? 'py-1.5' : 'pb-3 pt-4'}`} accessibilityRole="header">
              {section.title}
            </Text>
          )}
          renderItem={({ item }) => (
            <View className="flex-row" style={{ gap, marginBottom: GAP }}>
              {item.map((slug) => (
                <IconTile
                  key={slug}
                  slug={slug}
                  color={color}
                  selected={value === slug}
                  onPress={() => onPick(slug)}
                  testID={`pick-${slug}`}
                />
              ))}
            </View>
          )}
          ListEmptyComponent={
            <Text className="px-5 py-8 text-center text-xs text-muted" testID="icon-none">
              No icon matches that. Try a simpler word.
            </Text>
          }
        />
      </SheetPanel>
    </Modal>
  );
}
