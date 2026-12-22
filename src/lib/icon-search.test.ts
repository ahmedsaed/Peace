import { ICON_SET, iconLabel, iconsForName, searchIcons, SUGGESTED, suggestedIcons } from './icon-search';

const found = (query: string, group?: string) =>
  searchIcons(query, group ?? null).flatMap((g) => g.icons.map((icon) => icon.slug));

describe('searching', () => {
  it('returns everything, grouped, for an empty search', () => {
    expect(searchIcons('')).toEqual(ICON_SET);
    expect(searchIcons('   ')).toEqual(ICON_SET);
  });

  it.each([
    ['coffee', 'cup'],
    ['gym', 'dumbbell'],
    ['dentist', 'm-tooth'],
    ['mechanic', 'm-car-wrench'],
    ['Pets', 'paw'],
    ['bitcoin', 'm-currency-btc'],
  ])('finds %s', (query, slug) => {
    expect(found(query)).toContain(slug);
  });

  it('needs every word, so more typing only narrows it', () => {
    expect(found('birthday')).toContain('gift');
    expect(found('birthday cake')).toEqual(expect.arrayContaining(['m-cake-variant', 'm-cake-layered']));
    expect(found('birthday cake')).not.toContain('gift');
  });

  it('takes the name of a group as a word', () => {
    expect(found('garden')).toEqual(expect.arrayContaining(['pothos', 'm-bee', 'm-tractor']));
  });

  it('stays inside a chosen group, and leaves out the ones with nothing', () => {
    expect(found('', 'Travel')).not.toContain('cart');
    expect(searchIcons('dentist').map((g) => g.name)).toEqual(['Health']);
    expect(searchIcons('zzzz')).toEqual([]);
  });
});

describe('reading a name', () => {
  it.each([
    ['Dentist', 'm-tooth'],
    ['Gym membership', 'dumbbell'],
    ['Electricity', 'bolt'],
    ['Dog', 'm-dog'],
  ])('suits %s', (name, slug) => {
    expect(iconsForName(name, 3)).toContain(slug);
  });

  it('does not guess from three letters', () => {
    expect(iconsForName('Car', 20)).not.toContain('m-carrot');
    expect(iconsForName('Bar', 20)).not.toContain('scissors');
  });

  it('says nothing about a name it does not know, in any script', () => {
    expect(iconsForName('', 3)).toEqual([]);
    expect(iconsForName('مواصلات', 3)).toEqual([]);
  });
});

describe('what the editor offers', () => {
  it('fills two rows with no repeats', () => {
    for (const kind of ['category', 'account'] as const) {
      const icons = suggestedIcons(kind, 'Coffee', 'cup');
      expect(icons).toHaveLength(SUGGESTED);
      expect(new Set(icons).size).toBe(SUGGESTED);
      expect(icons[0]).toBe('cup');
    }
  });

  it('always has the pothos in the first row of six', () => {
    for (const name of ['', 'Food', 'Gym', 'Birthday party', 'Fast food burger']) {
      for (const chosen of ['dots', 'pothos', 'm-dog']) {
        expect(suggestedIcons('category', name, chosen).slice(0, 6)).toContain('pothos');
      }
    }
  });
});

describe('the set', () => {
  const icons = ICON_SET.flatMap((g) => g.icons);

  /** A testID is a regular expression to Maestro, and a slug is part of one. */
  it('has slugs that are safe in a testID', () => {
    for (const icon of icons) expect(icon.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('gives each one a name to be read aloud', () => {
    for (const icon of icons) expect(iconLabel(icon.slug)).toMatch(/[a-z]{2}/);
  });
});
