import type { ColorValue } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { ICON_SET } from '@/lib/icon-search';

/**
 * Slug -> glyph resolution.
 *
 * Categories and accounts store an icon *slug* (see src/db/seed.ts), never a
 * glyph, so replacing this set later is a code change rather than a data
 * migration. Unknown slugs fall back to `dots` instead of rendering nothing —
 * a missing icon should look deliberate, not broken.
 *
 * Paths are 24x24, single-path, designed to stay legible at 14px inside a
 * 26px circle.
 *
 * MOST CATEGORY GLYPHS ARE NOT HERE. They are Material Design Icons, chosen and
 * grouped in `scripts/make-category-icons.mjs`; `CATEGORY_PATHS` holds the ones
 * drawn for Peace, which the seed uses.
 *
 * THE SPLIT INTO MAPS IS THE POINT. Which glyphs the category picker may
 * offer used to be a second, parallel list of names, and keeping two things in
 * step by hand is a rule that gets forgotten — `filter` was added to the paths
 * and left out of the list on its first commit, which would have offered a
 * funnel as a category icon. Here a glyph's group *is* where it is written, so
 * there is nothing left to forget.
 */

/**
 * Navigation and chrome. These name a section or an action, not a category, so
 * the picker must never offer them — a category called "Groceries" wearing the
 * hamburger-menu glyph is a bug that only ever shows up in a screenshot.
 */
const CHROME_PATHS = {
  // --- header buttons and the side menu ---
  menu: 'M3 5h18v2H3V5zm0 6h18v2H3v-2zm0 6h18v2H3v-2z',
  // The lens is a ring, and a ring in a fill-only Path needs the inner circle
  // wound the *opposite* way (sweep-flag 1 against the outer's 0). Same winding
  // and non-zero fill would give a solid disc, which reads as a lollipop.
  search:
    'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm0 2.2a4.3 4.3 0 1 1 0 8.6 4.3 4.3 0 1 1 0-8.6zM15.2 16.6l1.4-1.4 4.9 4.9-1.4 1.4z',
  // The pupil is a HOLE, punched by winding it the opposite way (sweep-flag 1
  // against the almond's 0) — the same trick `search` uses for its lens. A
  // solid disc drawn the same way round would simply merge into the almond and
  // render a featureless eyelid, which is what the first attempt did.
  eye: 'M12 5C6.6 5 2.5 8.3 1 12c1.5 3.7 5.6 7 11 7s9.5-3.3 11-7c-1.5-3.7-5.6-7-11-7z M12 8.8a3.2 3.2 0 1 1 0 6.4 3.2 3.2 0 1 1 0-6.4z',
  // A CLOSED LID rather than the conventional slashed eye. A diagonal struck
  // through the almond needs the slash to be a gap AND a line — three
  // overlapping windings — and at 22px the overlaps count up into a
  // checkerboard rather than a line. Rasterise the alternative before assuming
  // the familiar shape is the drawable one. The lid is lifted so its optical
  // centre matches the open eye's; without that the icon appears to drop half a
  // pixel every time it is toggled.
  'eye-off':
    'M12 14.9c-4.4 0-8.3-2.5-10.3-6.2l1.9-1C5.3 10.8 8.4 12.9 12 12.9s6.7-2.1 8.4-5.2l1.9 1c-2 3.7-5.9 6.2-10.3 6.2z M3.4 15.1l1.9 1.1-1.7 2.9-1.9-1.1z M11 16h2v3.3h-2z M20.6 15.1l-1.9 1.1 1.7 2.9 1.9-1.1z',
  // A funnel, not the three-sliders glyph — `settings` already uses sliders,
  // and two controls one row apart drawn from the same shape would be read as
  // the same button.
  filter: 'M3 4h18v2.2l-7 7V21l-4-2.4v-5.4l-7-7V4z',
  // Sliders rather than a gear: eight gear teeth turn to mush at 20px.
  settings:
    'M3 6h9v2H3V6zm14 0h4v2h-4V6zm-4-3h4v8h-4V3zM3 16h4v2H3v-2zm9 0h9v2h-9v-2zM7 13h4v8H7v-8z',
  export: 'M11 3h2v8h3.5L12 16.5 7.5 11H11V3zM4 18h16v2.5H4V18z',
  info: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1 4h2v2h-2V6zm0 4h2v8h-2v-8z',
  back: 'M20 11v2H7.8l4.6 4.6-1.4 1.4L4 12l7-7 1.4 1.4L7.8 11H20z',
  // Points right. `back` is a LEFT arrow — using it as a row affordance would
  // read as "go back" on every settings row.
  chevron: 'M8.6 4L7.2 5.4 13.8 12l-6.6 6.6L8.6 20l8-8-8-8z',

  // --- tab bar ---
  records: 'M5 2h14v20l-2.3-1.6L14.4 22l-2.4-1.7L9.6 22l-2.3-1.6L5 22V2zm3 5v2h8V7H8zm0 4v2h8v-2H8z',
  // Pie chart: a disc with one wedge cut away, which reads at 22px far better
  // than a wedge alone (that renders as an ambiguous blob).
  analysis: 'M11 2.05A10 10 0 1 0 21.95 13H11V2.05zM13 2v9h9a10 10 0 0 0-9-9z',
  budgets:
    'M4 2h16v20H4V2zm3 4v3h10V6H7zm0 6v2h3v-2H7zm7 0v2h3v-2h-3zm-7 4v2h3v-2H7zm7 0v2h3v-2h-3z',
  accounts: 'M3 6h18v12H3V6zm2 3v6h14V9H5zm10 1.5h3v3h-3v-3z',
  categories: 'M2 11V3h8l11 11-8 8L2 11zm4-6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  // Off-device backup. Chrome, not a category: "Cloud" is not somewhere money
  // goes, and offering it in the picker would invite exactly that mistake.
  cloud: 'M6.5 19a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.64-1.02A4.75 4.75 0 0 1 17.75 19H6.5zm0-2h11.25a2.75 2.75 0 0 0 .1-5.5l-.85-.03-.2-.83a4 4 0 0 0-7.8.2l-.16.87-.88.06A2.5 2.5 0 0 0 6.5 17z',

  // --- attachments ---
  // The lens is a ring, so the inner circle is wound the OPPOSITE way to the
  // outer one — same trick as `search` above. Matching winding under a non-zero
  // fill gives a solid disc, which reads as a sticker rather than a lens.
  camera:
    'M9.2 3h5.6l1.2 2H20a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4l1.2-2zM12 8a5 5 0 1 0 0 10 5 5 0 0 0 0-10zm0 2.2a2.8 2.8 0 1 1 0 5.6 2.8 2.8 0 1 1 0-5.6z',
  // Solid capsule over an open cradle: the gap between them is 1.6 units and
  // was checked rasterised at 14, 18 and 22px — it holds at all three.
  mic: 'M12 2a3.2 3.2 0 0 1 3.2 3.2v5.6a3.2 3.2 0 0 1-6.4 0V5.2A3.2 3.2 0 0 1 12 2zM5 10h1.9v1a5.1 5.1 0 0 0 10.2 0v-1H19v1a7 7 0 0 1-6 6.93V20h3v2H8v-2h3v-2.07A7 7 0 0 1 5 11z',
  // A folder rather than a paperclip: a clip is mostly negative space and turns
  // to mush at 18px, which is the size this is actually drawn at.
  folder: 'M2 4h7.2l2 3H22v13H2V4z',
  // The tile a PDF gets, since it has no thumbnail. The folded corner is what
  // stops it reading as `records`, whose silhouette is otherwise close.
  document: 'M6 2h8l6 6v14H6V2zm8 1.6V9h5.4L14 3.6zM9 12h8v2H9v-2zm0 4h8v2H9v-2z',
  // Removes one attachment. A filled X, not two strokes — this Path has no
  // stroke, so line segments would render as nothing at all.
  close:
    'M5.6 4.2L12 10.6l6.4-6.4 1.4 1.4L13.4 12l6.4 6.4-1.4 1.4L12 13.4l-6.4 6.4-1.4-1.4L10.6 12 4.2 5.6z',
  // Hands a receipt to another app. Three SOLID dots, so nothing closes up at
  // the 18px it is drawn at. The bars are wound the SAME way as the dots: wound
  // against them, the non-zero fill punched a hole wherever the two overlap.
  share:
    'M18 2a3 3 0 1 0 0 6 3 3 0 1 0 0-6zM6 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6zM18 16a3 3 0 1 0 0 6 3 3 0 1 0 0-6zM6.5 12.86l12-7-1-1.72-12 7zM5.5 12.86l12 7 1-1.72-12-7z',
  /**
   * "This record has a receipt", on a list row.
   *
   * A PAPERCLIP IS MOSTLY NEGATIVE SPACE, and its legibility is set by the gap
   * rather than by the ink. Rasterised at the sizes it is actually drawn at,
   * the hole closes up and the whole thing becomes a blob below about 13px —
   * which is why the attach BUTTON uses a folder instead, and why this is drawn
   * at 14 rather than matching the 12px subtitle beside it. Widening the strokes
   * to compensate makes it worse, not better: the gap is what carries the shape.
   *
   * Centred on the 24-box. The first version was offset four units to the right,
   * which is invisible in isolation and obvious next to text.
   */
  paperclip:
    'M13 5.5a3.5 3.5 0 0 0-6 2.5v7a5.5 5.5 0 0 0 11 0V6h-2v9a3.5 3.5 0 0 1-7 0V8a1.5 1.5 0 0 1 3 0v7h2V8a3.5 3.5 0 0 0-1-2.5z'
  /**
   * "Let the model read this."
   *
   * Two SOLID four-point stars, which is why this one survives at 11px where
   * the paperclip beside it needs 14: there is no hole to close up. Checked at
   * the size it is drawn, per the rule in AGENTS.md.
   */,
  sparkle:
    'M13 2l1.9 5.6L20.5 9.5l-5.6 1.9L13 17l-1.9-5.6L5.5 9.5l5.6-1.9L13 2zM5.5 14l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6L2 17.5l2.6-.9L5.5 14z',
  // --- the assistant's composer ---
  // SOLID shapes, both. They sit inside an 18px button, and an outlined arrow
  // or a ring-shaped stop closes up at that size the way `refresh` does.
  // Centred on 12,12 — the send arrow's shaft and head share one axis.
  send: 'M12 3l8 8h-5.5v10h-5V11H4l8-8z',
  // Starts a new conversation. NOT `refresh`: the circular arrow already means
  // "repeats" here — Recurring, the Installments category, every upcoming row —
  // so in the chat header it read as "reload". A bubble with a plus says
  // "another conversation" and nothing else in the app claims it. The plus is
  // a cut-out, wound against the bubble so the default fill rule leaves it
  // empty; rasterised at 22px, its 2.4-unit arms stay open.
  // Adds a file to the next message. A plain plus, the same 2.4-unit arms as
  // the one cut into `chat-new`, centred on 12,12 — an action, not a thing, so
  // it reads as "add" rather than as a picture of a document or a folder.
  plus: 'M10.8 4h2.4v6.8H20v2.4h-6.8V20h-2.4v-6.8H4v-2.4h6.8V4z',
  'chat-new':
    'M5 3h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-4 4v-4H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm5.8 2.5v3.3H7.5v2.4h3.3v3.3h2.4v-3.3h3.3V8.8h-3.3V5.5z',
  stop: 'M6 6h12v12H6z',
  // The viewfinder's torch. A SOLID bolt, so it survives the 20px it is drawn
  // at; on and off are told apart by its colour, not by a second glyph.
  torch: 'M13.5 2L4.5 13.5h6L9.5 22l9-11.5h-6L13.5 2z',
  /**
   * A TAG, and deliberately NOT the `tag` glyph in the category map below.
   *
   * That one is the 45-degree kite, and it is already the Categories tab icon
   * — the two draw byte-identical paths. A label control wearing it would be
   * indistinguishable from the tab for the feature it exists to be an
   * ALTERNATIVE to, which is the one confusion tags cannot afford.
   *
   * So: horizontal, pointing right, with the eyelet punched by winding it the
   * opposite way, the same trick `search` and `eye` use. The eyelet is the only
   * thing separating this from a banner, and a hole is exactly what closes up
   * at small sizes — rasterised at 18 and 20, which is where it is drawn.
   */
  label:
    'M3 5h11l7 7-7 7H3V5zm4 5.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 1 1 0-3.4z',

  // --- setup ---
  /** Nine keys. Solid squares rather than outlines, so it survives 20px. */
  keypad:
    'M4 4h4v4H4zM10 4h4v4h-4zM16 4h4v4h-4zM4 10h4v4H4zM10 10h4v4h-4zM16 10h4v4h-4zM4 16h4v4H4zM10 16h4v4h-4zM16 16h4v4h-4z',
  bell: 'M12 2.5a1.5 1.5 0 0 1 1.5 1.5v.7A6 6 0 0 1 18 10.5v4.2l2 2.3v1H4v-1l2-2.3v-4.2a6 6 0 0 1 4.5-5.8V4A1.5 1.5 0 0 1 12 2.5zM9.5 19.5h5a2.5 2.5 0 0 1-5 0z',
  // Waiting its turn. The empty top bulb is what makes it an hourglass rather
  // than a bow tie, so it is a hole big enough to stay open at the 18px the
  // bank row draws it at — rasterised there.
  hourglass:
    'M5 2h14v2.4h-1.5v3.4L13.6 12l3.9 4.2v3.4H19V22H5v-2.4h1.5v-3.4l3.9-4.2-3.9-4.2V4.4H5zM8.7 4.4v2.6L12 10.6l3.3-3.6V4.4z',
  check: 'M9.5 15.6l9.2-9.2 1.8 1.8-11 11-5.6-5.6 1.8-1.8z',
  // A solid body with an open shackle: the gap inside the shackle is what
  // makes it a padlock, and it stays open down to 14px.
  lock: 'M7 10V7a5 5 0 0 1 10 0v3h-2.2V7a2.8 2.8 0 0 0-5.6 0v3H7zM5 10h14v12H5V10z',
} as const;

/**
 * Everything the category and account icon pickers offer, in the order they are
 * offered. Adding a glyph here is all it takes to make it pickable.
 *
 * `receipt` and `tag` duplicate the chrome glyphs `records` and `categories`,
 * which is fine and deliberate: chrome is never offered, so each shape still
 * appears exactly once in the picker.
 */
const CATEGORY_PATHS = {
  food: 'M8 2v8H6V2H4v8a4 4 0 0 0 3 3.9V22h2v-8.1A4 4 0 0 0 12 10V2h-2v8H8V2zm9 0c-1.7 0-3 2.7-3 6 0 2.6.8 4.8 2 5.6V22h2V2z',
  cart: 'M4 4h2l2.7 9.6a2 2 0 0 0 2 1.4h6.6a2 2 0 0 0 1.9-1.4L21 7H7m1 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0zm8 0a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0z',
  cup: 'M4 4h13v5a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V4zm13 2h2a2 2 0 0 1 0 4h-2V6zM3 18h15v2H3v-2z',
  bus: 'M4 16V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v10h-1.5a2 2 0 1 1-4 0h-5a2 2 0 1 1-4 0H4zm2-9v4h12V7H6z',
  taxi: 'M5 11l1.5-4A2 2 0 0 1 8.4 6h7.2a2 2 0 0 1 1.9 1.4L19 11v6h-2a1.5 1.5 0 1 1-3 0h-4a1.5 1.5 0 1 1-3 0H5v-6zm2.2-1h9.6l-1-3H8.2l-1 3zM9 2h6v2H9V2z',
  fuel: 'M4 3h9v18H4V3zm2 3v4h5V6H6zm10 1l3 3v8a2 2 0 0 1-4 0v-5h-1V9l2-2z',
  car: 'M5 11l1.6-4.3A2 2 0 0 1 8.5 5.4h7a2 2 0 0 1 1.9 1.3L19 11v6h-2.2a1.6 1.6 0 1 1-3.2 0h-3.2a1.6 1.6 0 1 1-3.2 0H5v-6zm2.3-1h9.4l-1.1-3H8.4l-1.1 3z',
  receipt: 'M5 2h14v20l-2.3-1.6L14.4 22l-2.4-1.7L9.6 22l-2.3-1.6L5 22V2zm3 5v2h8V7H8zm0 4v2h8v-2H8z',
  bolt: 'M13 2L4 14h6l-1 8 9-12h-6l1-8z',
  wifi: 'M12 20l3-3.5a4 4 0 0 0-6 0L12 20zM5.5 12.5a9 9 0 0 1 13 0l-2 2a6 6 0 0 0-9 0l-2-2zM2 9a14 14 0 0 1 20 0l-2 2a11 11 0 0 0-16 0L2 9z',
  bag: 'M6 7h12l1.2 13H4.8L6 7zm3 0a3 3 0 0 1 6 0h-2a1 1 0 0 0-2 0H9z',
  film: 'M3 4h18v16H3V4zm2 2v2h2V6H5zm12 0v2h2V6h-2zM5 10v4h14v-4H5zm0 6v2h2v-2H5zm12 0v2h2v-2h-2z',
  heart: 'M12 21S3 14.5 3 8.8A4.8 4.8 0 0 1 12 6a4.8 4.8 0 0 1 9 2.8C21 14.5 12 21 12 21z',
  // Every segment must be a closed filled shape — this Path has no stroke, so
  // open line segments (M5 8l3 2) render as nothing at all.
  flower:
    'M12 3a3 3 0 0 1 3 3 3 3 0 0 1-3 3 3 3 0 0 1-3-3 3 3 0 0 1 3-3zm0 8c3.3 0 6 2.5 6 5.5S15.3 22 12 22s-6-2.5-6-5.5S8.7 11 12 11zM4 6.5l3.5 2-1 1.7-3.5-2zM20 6.5l1 1.7-3.5 2-1-1.7z',
  shirt: 'M8 2l4 2 4-2 5 3-2 4-2-1v14H7V8L5 9 3 5l5-3z',
  house: 'M12 3l9 8h-3v10h-5v-6h-2v6H6V11H3l9-8z',
  book: 'M4 3h11a3 3 0 0 1 3 3v15H7a3 3 0 0 1-3-3V3zm2 2v13c0 .6.4 1 1 1h9V6a1 1 0 0 0-1-1H6z',
  phone: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm3 17h4v-1h-4v1z',
  plane: 'M2 13l20-9-4 18-5-6-4 4v-5L2 13z',
  gift: 'M3 9h18v3H3V9zm1 5h16v8H4v-8zm8-11a3 3 0 0 1 5 2h-5V3zm0 0v2H7a3 3 0 0 1 5-2zM11 9h2v13h-2V9z',
  paw: 'M6 12a2.2 2.2 0 1 0 0-4.4A2.2 2.2 0 0 0 6 12zm12 0a2.2 2.2 0 1 0 0-4.4A2.2 2.2 0 0 0 18 12zM9.5 7.5A2.2 2.2 0 1 0 9.5 3a2.2 2.2 0 0 0 0 4.5zm5 0A2.2 2.2 0 1 0 14.5 3a2.2 2.2 0 0 0 0 4.5zM12 12c-3 0-5.5 2.6-5.5 5A3 3 0 0 0 9.5 20c1 0 1.7-.6 2.5-.6s1.5.6 2.5.6a3 3 0 0 0 3-3c0-2.4-2.5-5-5.5-5z',
  bottle: 'M10 2h4v3l1.5 2A4 4 0 0 1 16 9.4V20a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V9.4c0-.9.3-1.7.5-2.4L10 5V2zm-1 9h6v3H9v-3z',
  shield: 'M12 2l8 3v6c0 5-3.4 9.2-8 11-4.6-1.8-8-6-8-11V5l8-3z',
  wallet: 'M3 6h15a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H3V6zm0-2h13v2H3V4zm13.5 9a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
  star: 'M12 2l3 6.5 7 .9-5 4.9 1.2 7L12 18l-6.2 3.3L7 14.3l-5-4.9 7-.9L12 2z',
  refresh: 'M12 4V1L8 5l4 4V6a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z',
  key: 'M14 2a6 6 0 0 0-5.7 8L2 16.3V22h5.7v-2.4h2.4v-2.4h2.4l1.6-1.6A6 6 0 1 0 14 2zm2.5 3a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z',
  tag: 'M2 11V3h8l11 11-8 8L2 11zm4-6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  // The slash is a filled quad, not a line, for the same reason as `flower`.
  percent:
    'M6.5 3a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zm11 11a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zM18.3 2.2l2.5 1.7L5.7 21.8l-2.5-1.7z',
  cash: 'M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4V6zm9 2.5L10.6 11H13l-1 4.5L13.4 13H11l1-4.5z',
  bank: 'M12 2l10 6H2l10-6zM4 10h2v8H4v-8zm5 0h2v8H9v-8zm5 0h2v8h-2v-8zm5 0h2v8h-2v-8zM2 20h20v2H2v-2z',
  dots: 'M6 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  calendar:
    'M7 2v2h10V2h2v2h2v18H1V4h2V2h2zm12 8H3v10h16V10zM6 12h3v3H6v-3zm5 0h3v3h-3v-3z',
  clock: 'M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm1 5h-2v6.4l4.6 2.8 1-1.7-3.6-2.2V7z',
  // Two opposed arrows. Deliberately NOT the same glyph as `refresh`, which is
  // already the Installments category — a transfer and a recurring charge
  // looking identical in the list is a real misread.
  transfer: 'M4 8h11V5l5 4.5-5 4.5v-3H4V8zm16 8H9v-3l-5 4.5L9 22v-3h11v-3z',

  // --- added later, all rasterised at 17px before being offered ---
  // `coffee` and a wrench were drawn too and dropped: at this size the first was
  // indistinguishable from `cup` and the second from `key`. A picker with two
  // identical circles gives no way to tell which one you chose.
  dumbbell: 'M2 9h2v6H2V9zm3-2h3v10H5V7zm4 3h6v4H9v-4zm7-3h3v10h-3V7zm4 2h2v6h-2V9z',
  briefcase: 'M9 2h6a2 2 0 0 1 2 2v2h4v14H3V6h4V4a2 2 0 0 1 2-2zm0 4h6V4H9v2z',
  music: 'M9 3h11v3H12v11a4 4 0 1 1-2-3.5V3zm11 5v6a3.5 3.5 0 1 1-2-3.2V8h2z',
  game: 'M7 7h10a5 5 0 0 1 0 10c-1.6 0-2.5-.8-3.3-1.6h-3.4C9.5 16.2 8.6 17 7 17A5 5 0 0 1 7 7zm-.5 3v1.5H5v2h1.5V15h2v-1.5H10v-2H8.5V10h-2zm9 1a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4zm2.5-2.2a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4z',
  scissors: 'M6 2l7 9.5-1.6 2.2L4 4.2zM18 2l-6 8.2 1.6 2.2L20 4.2zM6.5 15a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zm0 2a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm11-2a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zm0 2a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z',
  plant: 'M11 22v-7c-4 0-7-2.5-7-7 4 0 7 2.2 7 6V9c0-3.5 2.5-6 6-6 0 4.5-2.5 7-6 7v2c0-2.5 2-4.5 5-4.5 0 3.5-2.5 5.5-5 5.5v9h-2z',
  church: 'M11 2h2v3h3v2h-3v3.2l7 4V22h-6v-5a2 2 0 1 0-4 0v5H4V14.2l7-4V7H8V5h3V2z',
  ticket: 'M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4V6zm7 2v8h2V8h-2z',
  truck: 'M2 6h11v9H2V6zm12 3h3.5l2.5 3.2V15h-6V9zM6 16.5a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zm11 0a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z',
  water: 'M12 2c4 5 7 8.4 7 12a7 7 0 1 1-14 0c0-3.6 3-7 7-12z',
  sun: 'M11 1h2v3.5h-2V1zm0 18.5h2V23h-2v-3.5zM1 11h3.5v2H1v-2zm18.5 0H23v2h-3.5v-2zM4 5.4L5.4 4l2.5 2.5L6.5 7.9 4 5.4zm12.1 12.1l1.4-1.4L20 18.6 18.6 20l-2.5-2.5zM5.4 20L4 18.6l2.5-2.5 1.4 1.4L5.4 20zM16.1 6.5L18.6 4 20 5.4l-2.5 2.5-1.4-1.4zM12 6.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11z',
} as const;

/**
 * Slugs that draw a glyph a *pickable* slug already draws.
 *
 * `fork` and `food` are the same path, and both are seeded (Restaurants uses
 * `fork`, its Food parent uses `food`), so offering both gave the picker two
 * identical circles and no way to tell which one you had chosen. The slug has
 * to keep resolving, though — dropping it would render every seeded Restaurants
 * row as `dots`.
 */
const ALIAS_PATHS = {
  fork: 'M8 2v8H6V2H4v8a4 4 0 0 0 3 3.9V22h2v-8.1A4 4 0 0 0 12 10V2h-2v8H8V2zm9 0c-1.7 0-3 2.7-3 6 0 2.6.8 4.8 2 5.6V22h2V2z',
} as const;

/** The chosen Material Design Icons, and the pothos. */
const SET_PATHS: Record<string, string> = Object.fromEntries(
  ICON_SET.flatMap((group) => group.icons).flatMap((icon) => (icon.d ? [[icon.slug, icon.d]] : []))
);

/**
 * Every slug that resolves to a glyph. Rendering looks here; the picker does
 * not. A slug defined in two groups would have one definition silently win, so
 * `icon.test.ts` asserts the groups are disjoint.
 */
const PATHS: Record<string, string> = { ...CHROME_PATHS, ...CATEGORY_PATHS, ...ALIAS_PATHS, ...SET_PATHS };

export type IconName = keyof typeof PATHS;

/** Exported for the tests that police the groups. Not for rendering. */
export const ICON_GROUPS = {
  chrome: CHROME_PATHS,
  category: CATEGORY_PATHS,
  alias: ALIAS_PATHS,
  set: SET_PATHS,
} as const;

/** Every slug the icon picker may offer — by construction, not by filtering. */
export const ICON_NAMES = [...Object.keys(CATEGORY_PATHS), ...Object.keys(SET_PATHS)];

export function hasIcon(name: string): boolean {
  return name in PATHS;
}

export function Icon({
  name,
  size = 20,
  color = '#EFE4CE',
}: {
  name: string;
  size?: number;
  // ColorValue, not string: React Navigation hands tabBarIcon an opaque colour
  // on some platforms rather than a hex literal.
  color?: ColorValue;
}) {
  const d = PATHS[name] ?? PATHS.dots;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d={d} fill={color} />
    </Svg>
  );
}
