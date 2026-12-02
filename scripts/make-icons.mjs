/**
 * Generates every launcher/splash asset from one vector definition.
 *
 *   npm i --no-save sharp && node scripts/make-icons.mjs
 *
 * `sharp` is deliberately NOT a dependency: it ships a large platform-specific
 * binary and this script runs about twice a year. Installing it with --no-save
 * keeps it out of package.json and the lockfile, which `npm ci` validates
 * strictly (see AGENTS.md).
 *
 * The SVGs are written to assets/logo/ alongside the PNGs so the artwork stays
 * editable and diffable. Never hand-edit the PNGs — change the geometry here
 * and re-run.
 *
 * ANDROID ADAPTIVE ICON GEOMETRY, which is why the art looks "too small" here:
 * the launcher composes a 108x108dp canvas and masks it down to 72x72dp, with
 * only the central 66x66dp circle guaranteed visible on every launcher. So the
 * artwork is scaled to fit a circle of radius 0.5 * 66/108 = 30.6% of the
 * canvas. Art drawn edge-to-edge gets its corners eaten by a circular mask.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IMAGES = resolve(root, 'assets/images');
const LOGO = resolve(root, 'assets/logo');

const palette = {
  ground: '#17140F',
  surface: '#241F17',
  ink: '#EFE4CE',
  accent: '#E3A33C',
  transfer: '#75A8C4',
};

/** Wallet greens — deeper and more saturated than the in-app `income` sage. */
const WALLET = '#3F8055';
const CLASP = '#4A9463';
const CARD_BACK = '#2F6341';

const S = 1024;

// ---------------------------------------------------------------------------
// Geometry
//
// One coordinate system (0 0 1024 1024) shared by every layer, so the
// monochrome silhouette lines up with the colour art by construction rather
// than by two sets of numbers that drift.
// ---------------------------------------------------------------------------

/**
 * Back to front. The cards are drawn first and the wallet covers their lower
 * halves, so only the fan shows.
 *
 * The clasp is not decoration: without something breaking the right edge this
 * silhouette reads as a folder, not a wallet. It is the cheapest signal that
 * survives to 48px.
 */
const SHAPES = [
  { rect: { x: 270, y: 250, w: 300, h: 240, r: 36 }, fill: CARD_BACK },
  { rect: { x: 340, y: 296, w: 300, h: 210, r: 36 }, fill: palette.accent },
  { rect: { x: 410, y: 342, w: 300, h: 180, r: 36 }, fill: palette.transfer },
  { rect: { x: 200, y: 430, w: 560, h: 330, r: 66 }, fill: WALLET },
  { rect: { x: 650, y: 520, w: 180, h: 150, r: 48 }, fill: CLASP },
  { circle: { cx: 748, cy: 595, r: 30 }, fill: palette.accent, hole: true },
];

/**
 * A pothos leaf resting on the wallet face: the houseplant that asks for a
 * little regular attention and very little else, which is the whole pitch.
 * (The first mark had an upright sprout here, which read as "money that grows"
 * — an investing app's promise, not this one's. It was dropped in 1.38.3.)
 *
 * Drawn UPRIGHT about its own origin — notch at the top, tip at the bottom —
 * because a pothos only reads as one when the heart is unmistakable: two ROUND
 * lobes and convex sides sweeping into the point. Laid on its side, or built
 * from a stretched heart curve, it read as an arrowhead. Then rotated so the tip
 * hangs to the lower right, and the stalk leaves the notch.
 *
 * `place` centres the leaf AND stalk together on the open face left of the
 * clasp (x 200-650, y 430-760, centre 425,595). Their bounding box sits
 * (-10.5,-8) from the rotation origin at this scale, so the origin goes at
 * (435.5,603). Moving the stalk, the scale or the angle moves that offset:
 * rasterise the leaf alone, `trim()` it with sharp and read the box back.
 *
 * The vein is cut in the wallet's colour, and the stalk stays at 16 units: at
 * 48px it is a pixel and a half, which is as thin as it can go and still be
 * there.
 */
const LEAF = {
  outline: [
    'M 0 -76',
    'C 18 -110 66 -122 100 -102',
    'C 138 -78 136 -14 112 36',
    'C 88 86 44 122 0 164',
    'C -44 122 -88 86 -112 36',
    'C -136 -14 -138 -78 -100 -102',
    'C -66 -122 -18 -110 0 -76 Z',
  ].join(' '),
  vein: 'M 0 -64 C 4 0 4 70 0 136',
  stalk: 'M 0 -76 C -4 -104 -14 -128 -30 -148',
  place: 'translate(435.5 603) rotate(-42) scale(0.76)',
};

/** The leaf in `fill`, its vein in `veinFill` (the wallet, or a mask's white). */
const leaf = (fill, veinFill) => `<g transform="${LEAF.place}">
      <path d="${LEAF.stalk}" fill="none" stroke="${fill}" stroke-width="16" stroke-linecap="round"/>
      <path d="${LEAF.outline}" fill="${fill}"/>
      <path d="${LEAF.vein}" fill="none" stroke="${veinFill}" stroke-width="12" stroke-linecap="round"/>
    </g>`;

/**
 * Bounding box of everything above, and the scale that fits its furthest point
 * inside the guaranteed-visible circle (radius 341 of 1024). Recompute both if
 * the geometry moves.
 */
const BBOX = { cx: 515, cy: 505 };
const SAFE_SCALE = 0.9;

const rect = (c, fill) =>
  `<rect x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" rx="${c.r}" fill="${fill}"/>`;
const circle = (c, fill) => `<circle cx="${c.cx}" cy="${c.cy}" r="${c.r}" fill="${fill}"/>`;
const draw = (s, fill) => (s.rect ? rect(s.rect, fill) : circle(s.circle, fill));

/** Same shape, grown by `g` on every side — used to punch gaps in the mask. */
const grow = (s, g) =>
  s.rect
    ? { rect: { x: s.rect.x - g, y: s.rect.y - g, w: s.rect.w + g * 2, h: s.rect.h + g * 2, r: s.rect.r + g } }
    : { circle: { cx: s.circle.cx, cy: s.circle.cy, r: s.circle.r + g } };

/** @param scale 1 draws the art as defined; the adaptive foreground shrinks. */
const art = (scale) =>
  `<g transform="translate(512 512) scale(${scale}) translate(${-BBOX.cx} ${-BBOX.cy})">
    ${SHAPES.map((s) => draw(s, s.fill)).join('\n    ')}
    ${leaf(palette.ink, WALLET)}
  </g>`;

const GROUND = `<defs>
    <radialGradient id="g" cx="50%" cy="42%" r="72%">
      <stop offset="0%" stop-color="${palette.surface}"/>
      <stop offset="100%" stop-color="${palette.ground}"/>
    </radialGradient>
  </defs>
  <rect width="${S}" height="${S}" fill="url(#g)"/>`;

const svg = (body, background = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">
${background}
${body}
</svg>`;

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

/** Adaptive foreground: transparent, art inside the safe circle. */
const foreground = svg(art(SAFE_SCALE));

/**
 * Adaptive background. Flat #17140F vanishes into a dark wallpaper, so this is
 * a soft radial that lifts the centre just enough to read as a tile.
 */
const background = svg('', GROUND);

/**
 * Themed icons (Android 13+) use ONLY this image's alpha channel — the colour
 * is discarded and replaced by the wallpaper theme. So the shapes have to be
 * separated by transparent gaps rather than by colour: flattened to a single
 * silhouette, the cards and the clasp would merge into an unreadable blob. The
 * mask paints a gap around every shape before filling it, and knocks the clasp
 * button and the leaf out as holes (the leaf's vein stays solid, so it survives).
 */
const GAP = 16;

/**
 * The alpha-only silhouette, at a given scale and gap.
 *
 * Shared by the themed launcher icon and the notification icon because they are
 * the same problem at two sizes: Android throws the COLOUR away and keeps only
 * this image's alpha, so the shapes have to be separated by transparent gaps
 * rather than by colour. Flattened to one silhouette, the cards and the clasp
 * merge into an unreadable blob. The mask paints a gap around every shape
 * before filling it, and knocks the clasp button and the leaf out as holes.
 *
 * `gap` is a parameter and not a constant for exactly the reason the glyph rule
 * in AGENTS.md exists: a gap is measured in the FINAL pixels, not in these
 * coordinates. 16 units survives a 48dp launcher tile and closes up completely
 * in a 24dp status bar, so the smaller icon needs the wider gap.
 */
const silhouette = (scale, gap) =>
  svg(
    `<defs>
    <mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="${S}" height="${S}">
      <g transform="translate(512 512) scale(${scale}) translate(${-BBOX.cx} ${-BBOX.cy})">
        ${SHAPES.map((s, i) =>
          [
            // The first shape has nothing in front of it to separate from.
            i === 0 ? '' : draw(grow(s, gap), '#000'),
            draw(s, s.hole ? '#000' : '#fff'),
          ]
            .filter(Boolean)
            .join('\n        ')
        ).join('\n        ')}
        ${leaf('#000', '#fff')}
      </g>
    </mask>
  </defs>
  <rect width="${S}" height="${S}" fill="#fff" mask="url(#m)"/>`
  );

/** Themed launcher icon (Android 13+), inside the adaptive safe circle. */
const monochrome = silhouette(SAFE_SCALE, GAP);

/**
 * Status bar / notification icon.
 *
 * NOT the monochrome launcher layer, though it is tempting: that one is scaled
 * to sit inside the adaptive icon's guaranteed-visible circle, so it fills a
 * little over half its canvas. There is no mask here to hide from — Android
 * draws this at 24dp and adds its own padding — so art sized for the circle
 * arrives as a speck with empty space around it.
 *
 * NOTIF_GAP is more than double GAP for the same reason: at 24dp a 16-unit gap
 * is a third of a pixel and the wallet closes into a blob.
 */
const NOTIF_GAP = 36;
const NOTIF_SCALE = 1.34;
const notification = silhouette(NOTIF_SCALE, NOTIF_GAP);

/**
 * Legacy square icon (pre-adaptive launchers, web, stores). Only rounded
 * corners are applied, so the art can run larger than the adaptive layer.
 */
const legacy = svg(art(1.06), GROUND);

/** Splash: transparent, sized by `imageWidth` in app.json over a flat ground. */
const splash = svg(art(1.0));

// ---------------------------------------------------------------------------

const layers = [
  ['peace-icon-foreground', foreground, `${IMAGES}/android-icon-foreground.png`],
  ['peace-icon-background', background, `${IMAGES}/android-icon-background.png`],
  ['peace-icon-monochrome', monochrome, `${IMAGES}/android-icon-monochrome.png`],
  ['peace-icon-notification', notification, `${IMAGES}/notification-icon.png`],
  ['peace-icon', legacy, `${IMAGES}/icon.png`],
  ['peace-splash', splash, `${IMAGES}/splash-icon.png`],
];

mkdirSync(LOGO, { recursive: true });
mkdirSync(IMAGES, { recursive: true });

for (const [name, source, out] of layers) {
  writeFileSync(`${LOGO}/${name}.svg`, source);
  await sharp(Buffer.from(source), { density: 384 }).resize(S, S).png().toFile(out);
  console.log(`${out}  ${S}x${S}`);
}

// In-app mark for the drawer header. Rendered at 40dp, so 144px covers a 3.5x
// screen — pointing <Image> at the 1024px launcher icon would decode a
// megapixel to draw a thumbnail.
await sharp(Buffer.from(splash), { density: 384 })
  .resize(144, 144)
  .png()
  .toFile(`${IMAGES}/logo-mark.png`);
console.log(`${IMAGES}/logo-mark.png  144x144`);

// Favicon is the legacy icon downscaled; browsers render it at 16-32px.
await sharp(Buffer.from(legacy), { density: 384 })
  .resize(48, 48)
  .png()
  .toFile(`${IMAGES}/favicon.png`);
console.log(`${IMAGES}/favicon.png  48x48`);
