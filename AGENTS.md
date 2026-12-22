# peace — expense tracker

Local-first Android expense tracker. Expo SDK 57, React Native 0.86, React 19.2, TypeScript.

## Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v57.0.0/ before writing any code.
SDK 57 / RN 0.86 are newer than most training data — do not write Expo or RN APIs from memory,
and do not copy patterns from older tutorials (e.g. `expo-sqlite/legacy`, Expo Router v2 layouts).

## Toolchain

Everything is installed under `$HOME`, no sudo, no system packages. `~/.bashrc` exports:

```
JAVA_HOME=$HOME/.local/jdks/jdk-17.0.20+8
ANDROID_HOME=$HOME/Android/Sdk
PATH += $JAVA_HOME/bin, $ANDROID_HOME/{cmdline-tools/latest/bin,platform-tools,emulator}, $HOME/.maestro/bin
```

Non-login shells may not source `.bashrc`. If `adb`/`emulator`/`maestro` is not found, export those first.

## Commands

| Task | Command |
|---|---|
| Unit tests | `npm test` |
| Typecheck | `npm run typecheck` |
| Lint | `npm run lint` |
| Boot headless emulator | `npm run emu` |
| Screenshot the device | `npm run shot -- <name>` → prints PNG path |
| E2E flows | `npm run e2e` (against a release APK — see below; pushes `scripts/fixtures/` for the file picker first) |
| Release APK for your phone | `npm run apk` (arm64) |
| Release APK for the emulator | `npm run apk:emu` (x86_64) |
| Regenerate migrations | `npm run db:generate` (after editing `src/db/schema.ts`) |
| Regenerate app icons | `npm i --no-save sharp && node scripts/make-icons.mjs` |
| Regenerate category icons | `npm i --no-save @mdi/svg@7.4.47 && node scripts/make-category-icons.mjs` |
| Check the lockfile like CI does | `npm run verify:lock` |
| Validate the JS bundle without a device | `npx expo export --platform android` |
| Check every flow's testIDs without a device | `npm test -- flows` |
| E2E without an emulator to hand | Actions › **E2E** › Run workflow (manual) |
| Assistant against the real Gemini API — **costs money, ask first** | `PEACE_GEMINI_KEY_FILE=<file> npx jest src/assistant/live` |
| App lock E2E (sets, then clears, a device PIN) | `npm run e2e:lock` (flows in `.maestro/lock/`) |
| Assistant E2E with a real key — **costs money, ask first** | `PEACE_GEMINI_KEY_FILE=<file> npm run e2e:live` (flows in `.maestro/live/`) |
| Dev server | `npm start` |

## How to verify a change

Cheapest first — most changes never need a device.

1. `npm test` + `npm run typecheck` for logic.
2. `npx expo export --platform android` catches Metro/babel/NativeWind config breakage in ~30s.
3. Only then boot a device: `npm run emu`, then `npm start`, then screenshot.

**Added a route? `npm run typecheck` will lie to you.** `typedRoutes` is on, and the union of valid
hrefs lives in `.expo/types/router.d.ts`, which is written by **the dev server** — not by `tsc`,
and not by `expo export`. A stale copy rejects `router.push('/your-new-screen')` with a wall of
literal types. Start `npx expo start` once, wait for the file to change, then kill it by port.
CI is the mirror image: `.expo/` is gitignored, so a fresh checkout has no generated types at all
and the same push typechecks whether the route exists or not. Neither machine can catch a typo in
a route path on its own.

**Killing Metro: go by port, not by name.** Node renames its main thread, so a stale dev server
shows up as `MainThread` and `pkill -f "expo start"` misses it — while `pkill -f` *does* match the
shell running that very command, killing your own session instead. A leftover Metro keeps serving
a stale module graph, so edits appear to do nothing:

```
PID=$(ss -tlnp | grep -oP '8081.*pid=\K[0-9]+' | head -1) && kill "$PID"
```

To actually see the app: `npm run shot -- after-change` and read the returned PNG.
Drive the UI with `adb shell input tap X Y`, `adb shell input text "..."`,
`adb shell input keyevent KEYCODE_BACK`. Prefer Maestro flows in `.maestro/` for anything repeatable.

## Build flavors

One codebase builds two apps, chosen by `PEACE_FLAVOR` in `app.config.js`:

| Flavor | Application id | Launcher name | Updates |
|---|---|---|---|
| `oss` (**default**) | `dev.merope.peace.oss` | Peace OSS | GitHub release check in the drawer and About |
| `play` | `dev.merope.peace` | Peace | Play delivers them; the self-updater is off |

Everything local, every CI job, every GitHub release and every Maestro flow is `oss` unless
something asks otherwise — which is why every flow's `appId` is `dev.merope.peace.oss`. The two ids
differ ON PURPOSE: a GitHub build installs beside a Play install instead of over it, and moving
data between them is backup and restore. An unknown `PEACE_FLAVOR` throws rather than falling back.
JS reads the flavor through `flavor` / `selfUpdates` in `src/lib/build-info.ts`; put a per-flavor
difference behind one small module per concern, never as `if (flavor === …)` across screens.

**The Play upload is an AAB, built on request.** Actions › **Play bundle** › Run workflow builds
`flavor: play` through the same `build-apk.yml` every PR uses, hands back `peace-play-…aab` as an
artifact, and — unless the track input is `none` — uploads it to that track as a DRAFT, which
waits for "Roll out" in Play Console — and, with `internal` on (the default), RELEASES the same
versionCode to internal testing in the same edit, so it reaches the owner's phone within minutes
while the closed testers still wait for the click. The `open` input puts the same build on OPEN
testing — the API calls that track `beta` — and by default RELEASES it there at once (`completed`);
`draft` holds it for its own "Roll out" and `off` skips the track. Nothing builds or uploads one automatically, because every
upload burns its versionCode for good. **There is no key**: Workload Identity Federation lets this
workflow, in this repo, on `main`, act as the `peace-play-upload` service account for an hour
(`PLAY_WIF_PROVIDER` and `PLAY_SERVICE_ACCOUNT` are repository VARIABLES, not secrets). That account
can release to testing tracks of this one app and nothing else; production is a human's click.
**Production (public since 2026-11-19) is promoted, never uploaded**: Play Console › Test and
release › Production › Create new release › *Add from library* (or *Promote release* on a
rolled-out closed-testing release) puts the very bundle the testers ran in front of everyone, with
no build and no new versionCode. That is why there is no production workflow. Write a production
release's notes for people UPDATING — the first one introduced the app, every later one is the
`whats-new.json` entry. **Play's pre-review check blocks a release that requires hardware not
every device has**: a portrait lock implies a REQUIRED `android.hardware.screen.portrait`, and
`plugins/with-optional-portrait.js` declares it optional so tablets and Chromebooks can install.
The merope.dev Cloud organisation forbids service-account keys, so do not try to add one. The bundle is signed with our release key acting as the **upload key** —
Play App Signing re-signs it, which is the whole reason the play build's OAuth client takes Play's
SHA-1. Locally: `PEACE_FLAVOR=play npx expo prebuild --platform android --clean`, then
`./gradlew app:bundleRelease` in `android/`.

**Changing the application id makes a new app.** Builds before 1.16 were `com.ahmed.peace`; that
install does not upgrade into either flavor, it sits beside them until uninstalled. **Each id and
signing key also needs its own Android OAuth client** in Google Cloud, or Drive sign-in fails with
`DEVELOPER_ERROR` — and the `play` build is re-signed by Play App Signing, so its client takes the
SHA-1 from Play Console, not from our keystore. **Prebuild with `--clean` after a flavor or id
change**: a reused `android/` keeps the old package directory for `MainActivity`.

## Versioning

| Field | Where it comes from | When it changes |
|---|---|---|
| `version` (semver) | `app.json`, by hand | **every change that ships** — see the rule below |
| `versionCode` | `git rev-list --count HEAD` | every commit |
| `gitSha` | `git rev-parse --short HEAD` | every commit |

`app.config.js` layers the last two onto the static `app.json`; `src/lib/build-info.ts` reads
them back through `expo-constants`, and the About screen shows `1.0.0 (build 25)` plus the commit.
A build made from a dirty tree is marked `-dirty`, because it is not reproducible from its sha and
showing the sha unqualified is how you end up debugging code that was never in the APK.

**BUMP THE VERSION IN THE SAME CHANGE THAT EARNS IT.** A fix takes the patch digit, a feature takes
the minor; a major is still a human's call. Not afterwards and not at release time — the bump
belongs in the PR that did the work, or the build that gets reviewed and installed carries a number
that describes the one before it.

This is not bookkeeping. The release tag is `v<version>+build.<n>`, so leaving the semver alone
makes consecutive releases differ only in the build number — and that is not hypothetical, it is
why the update check in **Hard rules** below **cannot use the semver at all** and has to parse the
build number out of the tag instead: the same `version` has already gone out across five separate
releases. Every skipped bump makes the one number a person actually reads mean less.

`versionCode` moves on its own with every commit, which is what makes this easy to forget: the
About screen keeps changing, so nothing ever looks stale.

**A bump that a person would notice gets an entry in `src/constants/whats-new.json`**, in the same
PR: one to three plain sentences, written for the person holding the phone, never commit-speak.
That file is the in-app What's new sheet (shown once after an update, and from About), the Play
release notes (`play-bundle.yml` reads it when the notes input is empty) and the head of the GitHub
release — one source, so the three cannot disagree. A version with no entry shows no sheet, which
is right for a fix nobody would see. `whats-new.test.ts` holds the shape, the order, and Play's
500-character limit, which Play enforces only after the upload has burned its versionCode.

Three ways this breaks:

- **`npm run apk` does not refresh the version.** `versionCode` is baked into
  `android/app/build.gradle` by `expo prebuild`; Gradle alone reuses whatever is already there. Run
  `npx expo prebuild --platform android` first, or the APK will carry a stale number and Android
  will refuse the in-place upgrade. CI asserts the two agree.
- **A shallow clone makes every build "build 1".** `actions/checkout` defaults to `fetch-depth: 1`,
  so `git rev-list --count HEAD` returns 1. The workflows set `fetch-depth: 0` for this reason
  alone.
- Version numbers are only trustworthy in a release build. In development `Constants.expoConfig`
  reflects whatever the dev server last evaluated.

## Working on this repo

Development happens on branches with a PR into `main`. CI
(`.github/workflows/pr.yml`) runs typecheck, lint and unit tests in ~1 min, then
builds a signed APK and attaches it to the PR.

**The APK build lives once**, in `.github/workflows/build-apk.yml`, called by both the PR and the
release workflows. A release built by a drifting second copy of those steps would be a different
artifact from the one that was reviewed.

Merging to `main` runs `.github/workflows/release.yml`, which publishes a GitHub Release tagged
`v<version>+build.<n>` with the signed APK attached. The tag carries the build number because the
semver alone repeats across merges and the second release would collide.

**A job output whose value contains a secret is silently DROPPED, not masked.** The APK artifact was
named `peace-1.0.0-build28`, and `peace` is the value of the `PEACE_KEY_ALIAS` secret — so passing
that name between jobs produced an empty string, and the release step failed on `".apk"` with "no
matches found". `version` and `build-number` came through fine, which made it look like a typo in
one line rather than a rule about all of them. **The tell is `***` where the value should be in the
log.** Never build a cross-job output out of anything that might match a secret; glob for the file
instead.

**The release path cannot be tested from a pull request** — it only runs on push to `main`, so a
change to the `publish` job is unverified until it is merged. It has since run on every merge and
published a release each time, and installing from the Releases page is the normal way a build
reaches a phone — but that history is not a test, and the next edit to that job is as unproven as
the first was. Keep it small, and make it fail loudly rather than publish something broken: a
release with no APK attached looks installable and is not.

Three things that are true only because CI caught them, and will bite again:

- **`android/` is gitignored and generated.** CI runs `expo prebuild` itself. Never commit it,
  and never assume a file under it survives.
- **`expo-env.d.ts` is gitignored too**, so a fresh checkout has no ambient types. Anything the
  typechecker needs must live in the committed `types.d.ts`.
- **`npm ci` is stricter than `npm install`.** It validates the lockfile against package.json and
  rejects the inconsistent optional-dependency subtrees that `npm install` happily tolerates.
  **`npm run verify:lock` reproduces exactly that check in about a minute** — run it before pushing
  any dependency change, because a working tree that already has `node_modules` will never show you
  the problem.
- **`.nvmrc` pins an exact version on purpose.** It used to say `24`, so CI installed whatever the
  newest 24.x was and got a different bundled npm from the one here — and npm versions disagree
  about how optional platform subtrees are recorded. The result was a lockfile that `npm ci`
  accepted locally and rejected in CI, which makes local verification worthless. Bump it
  deliberately, and run `npm run verify:lock` after you do.
- **Be suspicious of `overrides`.** Two of them pinned `@emnapi/core` and `@emnapi/runtime`, which
  npm had stopped hoisting — so the override named a package the lockfile no longer contained and
  `npm ci` failed with `Missing: @emnapi/core@1.11.3 from lock file`. Removing them let npm nest
  those packages under `@unrs/resolver-binding-wasm32-wasi` where they belong, and the lockfile
  became self-consistent. An override that survives its original problem becomes the next one.

**Every flow skips onboarding — and a new one must too.** A fresh install opens on the welcome
screens, and every flow starts from `clearState`, so a flow without the skip dies on its first
`home-screen` gate looking exactly like a broken app. Copy the block every flow already has:

```yaml
- launchApp:
    clearState: true
    arguments:
      peace.onboarding: done
      peace.currency: EGP
```

Maestro hands `arguments` to the app as intent extras; `modules/launch-extras` reads the `peace.*`
ones and `src/lib/first-run.ts` honours them ONLY on a ledger opened for the first time, so they
change nothing on an existing install. The currency is pinned because a fresh install detects it
from the phone's region, and the fixtures are in pounds. `peace.theme` exists for the same reason
and is used only by the screenshot flows (`scripts/demo-shots.yaml`, `penny-shots.yaml`): a fresh
install follows the phone, the AVD is in light mode, and without it every listing image is Paper.
The E2E flows leave it out on purpose, so the suite runs in a light theme. `onboarding.yaml` is the
one flow that walks setup, and it asserts the choices on the screens that use them.

**`onboardingDone` defaults to `true`, and that is the migration.** Installs and backups from before
onboarding have no row for it, and a year-old ledger must not be greeted as new. Only a first
launch writes an explicit `false`. A setting added for a FRESH install's benefit needs the same
thought: what does a missing row mean for the people who already have the app?

**Maestro does not run on every push** — it needs a booted emulator, which is minutes rather than
seconds. Run `npm run e2e` locally before merging anything that touches a screen.

**When there is no emulator to hand, run the E2E workflow.** `.github/workflows/e2e.yml` is
`workflow_dispatch` only: it builds the x86_64 APK through the SAME reusable build the PR and the
release use (hence the `abi` input — an arm64 APK installs on the emulator and then dies on a
missing `libreactnative.so`), boots an emulator on a GitHub runner and runs the flows, uploading
Maestro's hierarchy dumps and screenshots so a failure is readable by somebody who cannot attach to
the device. `ubuntu-latest` runners have KVM, which is what makes this possible at all — an
environment without it (most cloud dev containers: no `/dev/kvm`, no `vmx`/`svm` in
`/proc/cpuinfo`) cannot boot an x86_64 image, and there is no software fallback worth having.

It is MANUAL and it is not a gate. Some flows want what a runner does not have — an API key, a
photo in the gallery, a Google account — so a red run there is as likely to mean "CI lacks
something" as "the app is broken". Start with `tags: core`, widen to a single flow by path, and
read the uploaded screenshots before believing a failure. It also proves nothing about a real
phone: Play Protect, the device's ICU data and anything about how the thing feels in a hand are
still only answerable on hardware.

**The part of a flow that CAN be checked without a device is checked by `npm test`.**
`src/lib/flows.test.ts` reads every `id:` in `.maestro/` and demands it exist in `src/` — a flow
naming an id that was renamed or mistyped otherwise fails on a machine with an emulator, looking
exactly like a broken app. It stops short where a testID is built from data: `archive-delete-${key}`
becomes `^archive-delete-.+$`, so the keys a flow spells out by hand are pinned separately against
the seed and the same `idSlug` the screen uses. It nearly shipped useless — generalising every
template turned `${testIDPrefix}-${option.value}` into `^.+-.+$`, which matches every hyphenated id
there is, so all 24 flows passed while nothing was being compared. A template only becomes a pattern
if it has a LITERAL head, and a case asserts that a made-up id is still rejected.

**Play Protect HARD-BLOCKS the sideloaded APK, on every update.** Declaring a
`NotificationListenerService` puts the app in the same class as `READ_SMS` and accessibility
services, and the block has no "Install anyway". No manifest change avoids it while the feature
exists — the declaration IS the capability. `adb install -r` uses a different path and works;
so does pausing Play Protect. Do not go looking for a signing or manifest fix, there isn't one.

### Run E2E against a release APK, not the dev build

```
npm run apk:emu                                    # x86_64, ~5 min
adb uninstall dev.merope.peace.oss
adb install -r android/app/build/outputs/apk/release/app-release.apk
npm run e2e
```

The dev build is the wrong target for flows and wastes a lot of time proving it:

- **`clearState` wipes the dev client's saved packager URL.** The next launch falls back to an
  embedded bundle that a debug build does not have, and dies on a `loadJSBundleFromAssets` red box.
  Flows then fail on their first assertion looking exactly like a broken screen.
- Even when it does connect, a cold launch re-downloads ~2,200 modules from Metro. Measured on this
  machine: **~200s for the dev build against 9s for the release APK**, and the whole suite went from
  17m17s to 4m41s.

Every flow still opens with `launchApp: clearState` followed by an `extendedWaitUntil` on
`home-screen`, which covers migrations and seeding on the fresh-install path. Keep the gate when
adding a flow; do not "fix" a slow launch by relaxing the assertions that follow it.

**`npm run apk` builds arm64 only — it will not run on the emulator.** The install *succeeds*
(arm64-v8a is in the emulator's `abilist`) and then the app dies at startup with
`couldn't find DSO to load: libreactnative.so`, which reads like a broken native module rather than
an ABI mismatch. `npm run apk:emu` builds x86_64 for the emulator; `npm run apk` stays arm64 for a
real phone. Check with `adb shell getprop ro.product.cpu.abi` against
`unzip -l …/app-release.apk | grep lib/`.

**"System UI isn't responding" fails the FIRST assertion of the first flow after a boot.** On a
tight-memory machine SystemUI misses its deadline during the first launch, Android throws a modal
over the app, and it swallows every tap — so Maestro dies on `home-screen is visible` looking
exactly like a broken app, while the app underneath is rendering perfectly. `scripts/emu-up.sh` now
sets `hide_error_dialogs 1` on the test AVD. If a flow ever fails on its launch gate again, take a
screenshot before believing it.

**Kill the Gradle daemon after a native build, not just before.** It idles at ~3 GB for hours; left
alive next to the emulator it starves the system, and the first symptom is Android's
"System UI isn't responding" dialog swallowing every `adb shell input tap` — which looks like the
app ignoring input. `pkill -f GradleDaemon`.

## Website

`site/` is **peace.merope.dev**: a Next.js app exported to static HTML and deployed to GitHub Pages
by `.github/workflows/site.yml` on every merge to `main` that touches it. It is its own npm project
(`cd site && npm ci && npm run build`, output in `site/out/`) and the app's tsconfig, eslint and jest
all skip it. Screenshots and the logo are copied in from `docs/screenshots/` and `assets/images/` at
build time, never committed twice. **The privacy policy is `site/content/privacy.md`** — a change
that makes the app send something new changes that file in the same PR, and the deploy refuses to
publish it while a `[PLACEHOLDER]` remains.

**Every page's metadata goes through `pageMeta` in `site/lib/meta.ts`.** Next merges metadata
shallowly, so a page that sets its own title but not its own `openGraph` unfurls with the HOME page's
title. The social cards are drawn at build time by `site/app/og/[card]/route.tsx` from the real
screenshots (so regenerating screenshots updates them) and written as `/og/<page>.png` — NOT through
Next's `opengraph-image.tsx`, which exports an extensionless file that GitHub Pages serves as
`application/octet-stream`, and Facebook and LinkedIn refuse to unfurl that. The marketing lines are
"Peace of mind. Piece of cake." — reuse them rather than inventing new taglines.

## Hard rules

- **Money is integer minor units.** `amount_minor` is a signed integer (negative = money out).
  Never store or arithmetic money as a float. Convert only at the render boundary via
  `src/lib/money.ts`. Any new money code needs a test in `money.test.ts`.
- **Money reaches a screen ONLY through `useMoney`, never `formatMinor`.** Amounts can be masked
  for reading the ledger in public, and there are sixty-odd places that render one. Written out at
  each of them, the rule gets missed at one — and the miss is silent and inverted: the header says
  amounts are hidden, the user turns the screen towards someone, and a figure is still sitting
  there. `src/state/money.ts` is the choke point and `no-unmasked-money.test.ts` fails if
  `formatMinor` appears anywhere under `src/app` or `src/components`. A helper that is not a
  component takes the `Money` type as an argument rather than reaching past it. Masking a
  formatted STRING rather than blurring a rendered one is also why it cannot half-fail: a blur
  fails open, leaving the number legible under a control claiming it is hidden. Geometry is
  deliberately not masked — the ring and the budget bars are proportions, and a proportion is not
  an amount. Exports are untouched by construction: the CSV writer and the backup deal in raw minor
  units and never format anything.
- **Hermes `Intl` is not Node's `Intl`.** Android ships less ICU data, and it degrades
  *silently* rather than throwing — `currencyDisplay: 'narrowSymbol'` returns `"EGP 12,500.00"`
  on device while Node returns `"E£12,500.00"`. A green `npm test` proves nothing about currency
  rendering. Anything touching `Intl` must be checked with a screenshot on a real device, and
  symbols belong in `SYMBOL_OVERRIDES` rather than trusting the platform.
- **The rate fetch must never be load-bearing.** Peace is local-first; a plane, a dead signal or a
  dead API cannot stop a record being saved. Every failure in `src/lib/fx.ts` ends with the rate
  field staying manual and the screen saying why. It also has a timeout — without one, a captive
  portal leaves the button spinning and the user cannot tell whether to wait or to type.
- **Do not collapse a network error into a friendly sentence and nothing else.** The first version
  did, and when it failed on a device that plainly had a working network there was nothing to debug
  from. Friendly message for the user, `console.warn` with the real error for whoever has to fix it.
- **Minor units are not comparable across currencies.** Yen has no decimal places, dinars have
  three — so converting is `amount x rate x 10 ** (decTo - decFrom)`, and the scale term is
  invisible in an EGP-only app right up until it is wrong by a factor of a hundred. Use
  `convertMinor` in money.ts; never multiply by a rate by hand.
- **Rounding money must be symmetric.** `Math.round` rounds toward +infinity, so `-0.5` becomes
  `-0` and a converted expense ends up a unit away from the matching income. And round only AFTER
  trimming float noise: `5000 * 3.03 * 0.01` is `151.49999999999997`, which rounds down and quietly
  loses half a unit on every conversion.
- **Split-screen is a supported layout, not an edge case.** Records get logged with a bank
  notification open beside the app, which leaves roughly 340dp of height instead of 800. Anything
  with a fixed-height stack must pin what the user needs (the keypad) and let the rest scroll —
  see `src/lib/layout.ts` and the comment in `src/app/record.tsx`. Test it without split-screen
  using `adb shell wm size 1080x1150`, and `adb shell wm size reset` afterwards.
- **A setting that nothing reads must not appear in Settings.** `SETTING_DEFAULTS` declares
  preferences ahead of the features that consume them, which is fine — but rendering a control for
  one before anything reads it ships a switch that silently does nothing. That is how an app
  teaches its user to stop trusting it. Add the row in the same change as the code that honours it,
  and prove it with a flow that asserts the value moving on a *different* screen.
- **Settings are read through `src/state/settings.ts`, never `getSetting` in a component.** The
  store is a write-through cache: SQLite stays the source of truth, and the in-memory copy is what
  makes a change repaint every screen rather than only the one that made it.
- **`LIKE` treats `%` and `_` as wildcards, and nothing warns you.** A user searching for "50%"
  matches the entire ledger; "Lunc_" matches "Lunch". Both look exactly like an ordinary search
  that found more than expected, which is why it survives review. Text goes through
  `likePattern` in `src/lib/search-query.ts` and every query carries `ESCAPE '\'` — and the test
  that catches a missing `ESCAPE` is the one searching for a note that *really does* contain a
  percent sign, not the one searching for a bare `%`. A bare `%` returns nothing either way.
- **A total under a capped list must be computed over the whole match, not the rows on screen.**
  Search caps its list at 300 because a one-letter query matches most of a ledger. Summing the
  array that was capped gives a number that silently means "the first 300 of them" — worse than
  showing no total at all. Two queries: one for the rows, one aggregate for the figures. The test
  runs with `limit: 1` and asserts the full total.
- **Never infer which side of the ledger a row belongs to from the sign of its amount.** A refund is
  an EXPENSE with a POSITIVE amount, so `amount_minor < 0 ? 'expense' : 'income'` reads it as
  income — and saving from there flips the sign and makes it one. Use `onExpenseSide` /
  `onIncomeSide` from `src/db/repo/predicates.ts`. This was fixed in the SQL first and then found
  again, by an E2E flow, in three JavaScript callers: `updateRecord` and two initialisers in
  `record.tsx`. Fixing the query layer is not fixing the rule. **A FOURTH caller was found later
  still** — the CSV export, which had no flow watching it and wrote every refund out as `income`,
  so a spreadsheet built from an export showed more income than was earned and more expense than
  was spent with a net that came out right and hid it. The rule now exists in JavaScript as
  `ledgerSide` in `predicates.ts`, beside the SQL. Never answer the question anywhere else.
- **A second reason to exclude a row is a second place to forget it.** There are now two kinds of
  row that are not ordinary spending — a transfer leg and a balance correction — and they have
  DIFFERENT consequences: both stay out of income and expense, but a correction still moves the
  running position. Written out at each of the six queries that need them, one gets missed, and the
  miss reads as a category screen quietly disagreeing with a header. `src/db/repo/predicates.ts`
  holds `countsAsSpending`, `movesPosition` and `movesAccountBalance`; never write the guard inline.
- **Negating zero gives negative zero, and it is a different value.** `Object.is(-0, 0)` is false,
  `toEqual` will not catch it, and it can reach the screen as "-E£0.00" on a card that is exactly
  settled. Anywhere money is negated at a boundary — `liability.ts` does it twice — normalise it.
- **A feature whose design keeps forcing awkward questions is usually the wrong feature.** Budget
  carry-over — an unspent limit growing next month's limit — had two questions with no good answer
  (does it compound into an unbounded balance? does an overspend carry as a debt?). Both existed
  because a limit that gets easier when you fail to use it is not a limit. Budgets keep no memory;
  what carries between months is *money*, and a running cash position needs no exceptions at all.
  When the exceptions pile up, re-read the premise before designing around them.
- **Two screens showing the same money must reconcile, and a test must say so.** `broughtForward` +
  this month's balance is exactly the Accounts total, opening balances included — `carry.test.ts`
  asserts that identity directly rather than testing each side on its own. Without it the two
  screens can drift apart and the user has no way to tell which one is lying. **And the fixture
  decides what the identity is worth**: it was asserted on a ledger with no archived account in it,
  which is exactly how it came to be false. `balanceByCurrency` skipped archived accounts and
  `broughtForward` never has, so putting an account away moved the Accounts total, left "Now" where
  it was, and neither screen said why. Money in an archived account has not been spent, so the
  TOTAL counts it and the list grew an Archived group to show where it is — a figure that includes
  money the screen never mentions is a screen disagreeing with itself. The version that looks
  consistent, filtering both sides, is the wrong one: the running position would drop whenever
  somebody tidied up, with no record explaining the fall. When a test asserts an identity, ask
  which states the fixture never reaches.
- **Percentages that are rounded independently do not add up to 100.** Three equal slices print
  33.3 three times, and a legend summing to 99.9 reads as a bug on a screen whose whole job is
  accounting for money. `sharePercents` in `src/lib/analysis.ts` distributes the error by largest
  remainder and breaks ties on the earlier index, so the same data never reorders itself between
  two renders. Drive chart *geometry* from the amounts, never from the rounded percentages, or the
  ring shows a hairline of background wherever the rounding went.
- **A single 100% slice is the arc a donut cannot draw.** Start and end land on the same point, so
  the renderer draws *nothing at all* — and one category owning a whole month is common, not an
  edge case. It has to be special-cased into two half-circles. Same family: an SVG path containing
  `NaN` renders nothing on Android rather than throwing.
- **Group by month in JS, not with SQLite's `localtime`.** That modifier reads the *process*
  timezone, so the same database buckets differently on a phone set to Cairo and on CI set to UTC,
  and an 11pm purchase on the 31st lands in the wrong month. `periodBounds` gets local calendar
  boundaries right and is tested; N indexed range queries cost nothing next to being correct.
- **A month does not necessarily start on the 1st — never compute one yourself.** Settings › Money ›
  *Month starts on* runs months from any day 1–28, for people paid on the 25th, and every screen,
  query, search chip and Penny tool that thinks in months goes through `periodOf` / `periodBounds` in
  `src/lib/period.ts`, which read that setting. `new Date(y, m, 1)` anywhere else is a second answer to
  "which month is this record in" — and the miss is silent: the screen it is on simply disagrees with
  Records by a few days a month. A custom month is NAMED after the calendar month holding most of it
  (25 Sep – 24 Oct is "October"), so budgets keyed `YYYY-MM` stay attached to the stretch of time
  people mean. The start day is module state set by the settings store (`configurePeriods`); a test
  that changes it resets it in `afterEach`. **A component never calls `formatPeriod` directly** — it
  uses `usePeriodLabel()`: the React Compiler memoises components on their props, so MonthHeader went
  on saying "October 2026" after the start day moved, because its `period` prop had not changed and
  the module state behind it is invisible to the compiler. Weeks follow `weekStart` the same way, and only the date
  picker and Penny's week buckets are week-shaped — do not add a third without the setting reaching it.
- **A default that only works for someone with history is a dead feature.** `suggestBudgets` first
  averaged the three months *before* the one being budgeted, which returns nothing for a ledger a
  few weeks old — precisely the person who has never set a budget, i.e. the entire audience. It now
  falls back to the month being budgeted and says which basis it used. Whenever a feature reads
  past data, work out what it does on day one.
- **When the number changes, the sentence above it has to change too.** The budget offer read
  "Rounded up from your average" directly beneath "No full month to go on yet" — two lines
  contradicting each other about the figure the user was being asked to commit to. Copy tied to a
  computed value belongs in the same conditional as the value.
- **A rule kept in a parallel list is a rule that gets forgotten — make it structural.** Which
  glyphs the category picker may offer used to be a second list of names filtered out of the path
  map, and it was forgotten on the very next glyph added: `filter` went into the paths and not into
  `CHROME`, which would have offered a funnel as a category icon. `icon.tsx` now holds three
  separate maps and `ICON_NAMES` *is* the category one, so a glyph's group is where it is written.
  Look for the same shape wherever a comment says "remember to also add it to…".
- **A glyph's legibility is set by its GAP, not its ink — rasterise it before shipping it.** A
  paperclip is mostly negative space: at 11px its hole closes and it becomes a blob, and widening
  the strokes to compensate makes it worse. `convert` on a one-line SVG at the exact `size` prop
  answers this in seconds and costs nothing, where finding out needs a 4-minute APK build and an
  emulator. Check the CENTRING the same way — the first paperclip was four units right of centre,
  invisible on its own and obvious beside text. Solid shapes (`document`) survive small sizes;
  rings (`search`, `camera`, `paperclip`) need ~14px, which is why the attach button is a folder.
  A BADGE is the extreme of this: the refund mark has 10px to work in, where `refresh` — the
  obvious circular-arrow choice — closes into a featureless blob. A solid arrow survives it, and
  reads as "came back" more directly anyway.
- **A control floating over a scrollable strip needs trailing padding, or the last item is
  unreachable.** The attach buttons once overlaid the receipt previews to save a row of height;
  without `paddingRight` equal to the buttons' width, the final thumbnail came to rest UNDERNEATH
  them and no amount of scrolling freed it — and the last one added is exactly the one you want to
  look at. (They now share a row with the tags instead, and the strip sits above them.)
  Same family: badges that overhang a tile's corners are sliced off by the scroll view's bounds
  unless the content has padding on those edges too. Both are invisible until there are enough
  items to overflow, so test with more than fit.
- **Add a `testID` to anything a flow needs to find.** Maestro matches on it; text labels change.
- **testIDs must be regex-safe** — letters, digits, hyphens between words. Maestro matches ids as
  **regular expressions**, so `key-op-+` reads as "`key-op` then one or more hyphens" and silently
  taps the *minus* key. That shipped a green E2E test that saved `120 - 35` while claiming to test
  `120 + 35`. Never put `+ * ? . ( ) [ ] |` in a testID.
- **A passing flow that asserts nothing specific proves only that the app did not crash.** Assert
  the value the user would check, not just that a screen appeared.
- **A safety net has to be reachable.** Restore parks the pre-restore database in the cache under a
  FIXED name — not the dated one exports use. The first version reused `peace-<date>.db`, so tapping
  "Back up everything" on the same day deleted it: the screen promised the restore was undoable
  while the only thing making it undoable was one tap from destruction. There is now an explicit
  "Undo last restore" button, because a recovery file the user cannot reach is not a recovery.
- **A state you can enter from the UI must be one you can LEAVE from the UI.** Archiving is set by
  a toggle in an editor you reach by tapping the thing in a list — and every one of those lists
  hides what is archived, so the switch that undoes it sat behind a row that no longer existed. An
  archived account holding money was at least an untappable line in the Now breakdown; one at zero
  appeared on no screen at all. The first fix put an **Archived** section in Settings — which made
  the way out live in the one place the thing ISN'T, and cost a second vocabulary for archiving on
  top of the four that already existed. Each list now carries its own archive, collapsed, at its
  foot: the way back lives where the thing left from, so Settings needs no opinion about it and
  tags got a list of their own (`/tags`) rather than half a home in a picker.
  **The tell is a writer with one caller**: `setTagArchived` was only ever called with `true`, and
  `categories.archived` was READ by every picker and written by nothing — a filter with no way to
  set it is a feature that exists only in the schema. Grep a boolean setter for its callers before
  believing the state is reachable in both directions. A flow proves the way back by asserting the
  thing is on a DIFFERENT screen afterwards, never that the sheet listed it.
- **A refusal has to hand over the list.** An archived account or category can only be deleted
  once nothing points at it, and for good reason: `transactions.account_id` CASCADES, so deleting
  an account with history takes every record on it — a month that suddenly balances differently
  with nothing to say why — and `category_id` is SET NULL, which loses what the money went on and
  cannot be reconstructed. But "you cannot delete this" is a dead end, so **a refusal is never a
  sentence, it is always a destination**: the Delete row carries the COUNT instead of a dead
  button, and pressing it opens search filtered to exactly those records. The app never names a
  number it will not show you. **BOTH GUARDS LIVE IN THE REPOSITORY.** `deleteCategory` used to
  delete unconditionally — "safe by construction", since the money survives — while Settings
  refused the very same delete and handed over the list: one entity, one word, two opposite
  behaviours, and the lossy one was the only one a user would find. It now refuses like
  `deleteAccount` does, counting through `categoryRecordCountDeep`, which is also what
  `checkDeletion` calls: a parent is answerable for its CHILDREN's records too, and a shallow
  count would wave through a "Food" holding a year of "Groceries". **The count and the list must
  come from one query** — `checkDeletion` returns the filter it counted with and the screen hands that same
  filter to the search page, or the sheet says 4 over a list of 3 and somebody goes looking for a
  record that is not there. The one place they cannot agree by construction: search lists a
  transfer ONCE, as the leg the money left on, so an account that has only ever RECEIVED transfers
  holds rows `accountId` cannot find. `counterAccountId` reaches them, and the blocking count
  comes from `accountRecordCount` — the ledger — because that is what the delete would actually
  refuse on. A TAG is the deliberate exception: its links cascade and touch no money, so nothing
  blocks it and the count becomes the COST, said before the second tap rather than in the sentence
  afterwards.
- **Editing is a form; everything else is a long press.** Archiving, correcting a balance and
  deleting all used to live at the foot of the entity editor, which meant opening a thing to
  change it in order to remove it, and put Delete directly beneath Save. They are on one sheet
  now — `entity-actions.tsx`, modelled on the `RecordActions` records have used all along, with
  the per-kind rules in `lib/entity-actions.ts` so they are not written out at three call sites.
  Two side effects worth knowing: the flows that used to `scrollUntilVisible` past an icon grid
  that grows with every new glyph no longer have anything to scroll past, and a screen that shows
  a snackbar needs `raised={!!said}` on its FAB or the message sits under it.
- **A message belongs where the action was, not at the top of the list.** Archiving a category you
  had scrolled down to and held rendered its confirmation off-screen above you — a screen
  answering a question where nobody was looking. `Snackbar` is pinned, so it arrives where the tap
  did; it takes a `testID` per screen so a flow can tell two of them apart.
- **`flows.test.ts` is blind to an id that collides with a template's prefix.** A row keyed
  `account-${account.id}` becomes the pattern `^account-.+$`, which happily matches
  `account-archived` and `account-delete` — so when those testIDs were deleted from the app, every
  flow still naming them passed the validator and failed only on a device. The test is doing what
  it was designed to do; the limit is structural. When you remove a literal testID that shares a
  prefix with a data-driven one, only an E2E run can tell you the flows are still honest.
- **Archiving travels along the category tree, and it has to go both ways.** A live category has a
  live parent: archive "Food" and leave "Groceries" behind, and `buildCategoryTree` promotes the
  child to top level — a sub-category silently becoming a heading, which reads as a bug in the
  picker rather than as something the user did. Restore a child whose parent is still away and the
  same promotion happens in reverse. So archiving cascades DOWN to the children and restoring
  pulls the parent UP, and restoring a parent deliberately leaves its children put away: dragging
  back a sub-category somebody retired on its own is the one direction that undoes a decision
  nobody made twice. Both cascades live inside `updateCategory`, beside the `kind` cascade they
  are modelled on, so no caller can set the flag and miss them.
- **A file that exists is not a file that has content.** The backup flow passed while producing a
  **0-byte** `.db` — `File.copy()` is async and was being called synchronously, so the share sheet
  offered an empty file under a perfectly correct filename. Nothing downstream could tell. Every
  export now goes through a size check that throws, the size is rendered in the UI, and the flow
  asserts a non-zero one. Anything that writes a file needs the same treatment: assert the bytes,
  not the name.
- **Google withdrew custom URI scheme redirects for Android OAuth clients**, and deprecated
  loopback redirects with them — so `expo-auth-session` cannot carry a Google grant on this
  platform at all. That leaves the device flow (RFC 8628) or the native Sign-In SDK. Both were
  built; the native one won because **an Android OAuth client has no client secret**. It is
  identified by package name plus the SHA-1 of the signing certificate, so there is nothing to
  paste into Settings, nothing to bake in from CI, nothing extractable from the APK, and **no
  refresh token to store** — `getTokens` mints one from the grant on the device. Credentials you
  never hold are credentials you cannot leak.
- **An APK signed with an unregistered certificate fails sign-in with `DEVELOPER_ERROR` and no
  further detail.** Debug and release builds are signed differently and each needs its own Android
  OAuth client. `google-auth.ts` names this case explicitly, because the raw code sends you looking
  at scopes and consent screens for an afternoon.
- **Disconnecting Drive calls `signOut`, NEVER `revokeAccess`.** Revoking withdraws the grant, and
  Google deletes the app-data folder when that happens — so a user tapping "Disconnect" to pause
  backups would silently destroy every backup they had. Disconnecting and deleting must never be
  the same gesture.
- **Prune old backups AFTER a successful upload, never before.** Pruning first means a failed
  upload leaves the user with fewer backups than they started with: the system destroying its own
  safety margin at the exact moment it is failing. Mutating the order fails two tests in
  `drive.test.ts`.
- **Everything needed to open a sealed backup travels inside the file** — salt, scrypt cost, nonce
  and tag. A fresh install on a new phone needs the file and the passphrase and NOTHING else. The
  first version generated a random 256-bit key instead, which is cryptographically stronger and
  useless: it lived in the device's secure store, so the one scenario backups exist for is exactly
  the scenario where the key is gone. Whenever a recovery feature holds a secret, ask what survives
  the device.
- **Passphrases are NFC-normalised.** The same accented character can be typed as one code point or
  two depending on the keyboard, and the two hash differently — so restoring on a new phone would
  reject the passphrase the user is certain is right. A recovery bug that only appears on the worst
  day.
- **The Drive copy is a convenience, not the safety net.** `appdata` is unreachable from any
  browser and is scoped to the OAuth client, so deleting the Cloud project orphans the bytes
  permanently. The reachable backup is still the local one written to a folder the user picks.
- **A recurring occurrence is computed from the rule's START by index, never from the one that
  fired last.** A monthly rule anchored to the 31st must fire on 28 February and then on 31 MARCH.
  Derive each date by adding a month to the previous one and February poisons every month after it
  — the rule silently walks back to the 28th forever, and a payment is three days early for the
  rest of its life. Deriving occurrence *n* from the start means clamping applies to one month and
  cannot leak. Same design gives 29 February yearly its 29th back in the next leap year.
- **What a rule owes is DERIVED, never stored.** A pending row in `transactions` would be a third
  reason for every total to exclude something — forever, and in backups, exports, search and
  analysis — for records that are not real yet. Due rows are merged into the records list at render
  time, so the blast radius is one screen. `nextRunOn` moves only once something has actually been
  written or explicitly skipped, so closing the app mid-decision changes nothing.
- **Tell the rule only AFTER the record is written.** Tapping a due row opens the ordinary record
  screen — editing the amount first is the point, because "the rent went up" is the common case —
  so the write happens elsewhere and `advanceRule` runs after it returns. Advancing first loses the
  occurrence if the save then throws; not advancing at all enters it twice tomorrow.
- **An empty state must be gated on what is RENDERED, not on one of its sources.** The records list
  checked `rows.length === 0` and knew nothing about due rows, so a month with no records but a
  standing order owing money rendered "No records this month" and hid the very thing the feature
  exists for. Gate on the merged sections. Every unit test passed throughout.
- **A background task reads settings from SQLITE, never from the zustand store.** It runs in a
  headless JS context with no React tree, so the store was never loaded and hands back its built-in
  defaults — `driveCadence: 'off'` — and the task would decide there was nothing to do, forever,
  with nothing in any log to say why. A store is a UI cache; the database is the truth.
- **Heavy synchronous work on the JS thread freezes the app, and Android never notices.** The
  Drive catch-up runs when the app opens, and packing a backup was one `zipSync` over the ledger
  and every receipt: seconds in which the screen drew and no tap landed. It happened about three
  times in two months, it was not an ANR, and nothing in Play's vitals or a crash log showed it.
  **Slicing the work does not fix it — moving it off the thread does.** The first fix packed in
  12ms steps with `setTimeout(0)` between them, and on a phone it turned a 2-second freeze into
  minutes of crawling: every pause costs at least a frame, the Records list renders in batches
  through the same queue, and the log still showed 4-second stalls inside `backup:zip`. Packing
  and scrypt now live in `modules/backup-archive` (Kotlin, background dispatchers, disk to disk),
  and JS only awaits a promise; `containerLayout` in `lib/container.ts` still decides the format,
  so the native writer has no opinion about it. Use `Coroutine` + `withContext` in a module like
  that: a plain `AsyncFunction` runs on the ONE queue every Expo module shares, so a long job there
  stalls file reads and crypto behind it. The Kotlin was checked on a JVM against the RFC 7914
  vectors, noble and `readContainer` — the compiler is in the Gradle cache, no device needed.
  Anything else that loops over megabytes in JS belongs native too. **The stall recorder** (`state/stalls.ts`)
  is how the next one gets found: wrap long work in `track` / `trackSync` with a name per PHASE,
  and a freeze is written to a local file with every job that overlapped it, shown under About ›
  Slow moments (`adb logcat | grep stalls` sees it live). The watcher must stay the first thing
  mounted in the shell — sibling effects run in order, and a watcher that starts after the job has
  the thread cannot see it.
- **Anything that runs with the app closed is imported from `index.js`, never only from a screen.**
  Android can start the JavaScript without a screen, and expo-router loads the files under `src/app`
  only when it renders. The Drive backup task was defined through `_layout.tsx`, so on a headless
  start it did not exist, and expo-task-manager UNREGISTERS a task it cannot find. A probe logged
  `isTaskDefined: false`; nothing else said so. Such code also runs before migrations after an
  update (`schemaIsCurrent`). Bank messages are read this way by `BankReadWorker.kt`, which starts
  the ordinary catch-up through a headless task. Test it on an emulator: `adb root`,
  `kill -9` the app's pid (a force-stop cancels the work), then `adb emu sms send`.
- **WorkManager is an accelerator, never the mechanism.** It defers at the OS's discretion, and a
  force-stop — by the user or by an OEM battery manager "helping" — cancels pending work until the
  app is launched again. The on-open catch-up is what actually delivers a weekly backup, because
  this is an expense tracker and it gets opened. Ask to be woken roughly twice a day and do nothing
  unless a backup is owed: the OS gives no guarantee about *when*, so frequent cheap no-ops converge
  far better than one weekly request that gets missed.
- **A scheduled notification says what it knew when it was ARMED, not when it fires.** No
  JavaScript runs at fire time — the content is frozen into AlarmManager — so "3 bank messages
  waiting" is a snapshot. The reminder is safe to word with real numbers anyway, because of an
  asymmetry worth checking before you rely on it: every path that LOWERS a count (reading a
  message, settling a repeat, writing a record) goes through the UI and re-arms, while the things
  that RAISE one (a bank alert at 2am, midnight making another occurrence due) need no app at all.
  So it can only ever under-report. Work out which direction your staleness runs before putting a
  number in something you cannot take back. And no push service is involved in any of this: local
  notifications are the OS's, not a server's, which is the only reason a local-first app can have
  them.
- **A repeating `DAILY` trigger cannot sit one day out.** It fires at the next occurrence of its
  time, so "skip tonight, we already recorded" is unsayable — the only way to suppress one
  occurrence is to own each one. (Whether that skip happens at all is a SETTING, not a decision
  made in code: skipping reads the notification as "you have not logged anything", while somebody
  building a habit wants a fixed daily cue whose whole value is that it does not vanish on the days
  it is working. When a default encodes an assumption about what a feature is FOR, check whether
  the opposite reading is also reasonable before hard-coding it.) `lib/reminder.ts` lays a rolling 14-day window of one-shot `DATE`
  triggers and rebuilds it from scratch on every launch and foreground; patching the window instead
  is a diff nobody can hold in their head whose failure is one stale entry among thirteen fresh
  ones, invisible until it fires. The cost is honest and bounded: an app unopened for a fortnight
  stops reminding, which is the same catch-up story as the Drive backup and is reported by the
  readback below rather than hidden.
- **A switch that means "notifications will arrive" may only be ON when they can.** `POST_NOTIFICATIONS`
  is a runtime permission, revocable three screens deep in system settings, and a force-stop or an
  OEM battery manager drops the alarms without touching a single setting in this app — so the
  stored flag is an intention and nothing more. Refusing the permission turns the switch back OFF
  rather than leaving it on above a warning, and the settings card reads the schedule back from
  Android (`getAllScheduledNotificationsAsync`) instead of describing its own state. "The switch
  says on and nothing ever arrives" is the one failure this feature is most prone to, and a
  readback is the only thing that can see it. The E2E flow asserts that line for the same reason:
  there is no second screen to prove it on, and a readback cannot pass by the app agreeing with
  itself. Exact alarms need no chasing — expo-notifications uses `setExactAndAllowWhileIdle` when
  `canScheduleExactAlarms()` allows and `setAndAllowWhileIdle` otherwise, so the degradation is
  lateness, not silence.
- **Maestro's `launchApp` GRANTS runtime permissions, so a flow can never see the denied state.**
  The reminders flow carries an optional tap on the system "Allow" dialog and it has never once
  fired on the emulator — Maestro had already granted `POST_NOTIFICATIONS` before the app drew. The
  branch is still right for a real phone, but nothing in a green suite is evidence that the refusal
  path works. Worse, it silently undoes an `adb shell pm revoke` performed between steps, which is
  how a self-heal test can appear to fail while the code is correct. To exercise a denied
  permission: `pm revoke`, launch with `adb shell monkey` or `am start`, and drive the already-open
  app with a flow that has NO `launchApp` in it.
- **The monochrome launcher layer is not a notification icon.** It is scaled to sit inside the
  adaptive icon's guaranteed-visible circle, so it fills a little over half its canvas — and a
  status bar icon has no mask to hide from, arriving as a speck with empty space around it. The
  gap between shapes is the other half: Android keeps only the ALPHA, so the separation that makes
  a wallet read as a wallet is measured in FINAL pixels, and 16 units that survive a 48dp tile
  close into a blob at 24dp. `scripts/make-icons.mjs` takes scale and gap as parameters for exactly
  this, and the answer came from `convert`-ing the PNG to 24px and looking at it — same rule as
  every other glyph here.
- **A surviving mutant is a question, not a verdict.** `shouldBackUp` had an explicit
  `cadence === 'off'` guard that no test could kill — because `backupDue` already owned that rule.
  The line was dead, not the test weak. Deleting it put the rule back in one place, where mutating
  it now fails tests in both files. When a mutant survives, ask whether the code is redundant before
  assuming the assertion is.
- **A new capability belongs on the screen that already has its inputs, not on a screen of its
  own.** Recurring rules first got a whole page: name, amount, and chip lists standing in for the
  account and category pickers — a worse copy of the record screen, and a second place to fix every
  time either changed. Repeating is now a property you set while entering the record, and the rules
  screen kept only what a list can do that a form cannot: pause, delete, and see what is scheduled.
  Ask what the new screen would duplicate before building it.
- **A rule created from a record must be advanced past that record's own date.** The rule starts on
  the day the record is dated, so the occurrence just written is immediately owed — and the screen
  offers it back as a due row, showing one payment twice. Write the record, create the rule, then
  settle the first occurrence.
- **`!` is the one construct that turns a compile-time guarantee into a runtime promise.** The
  rules screen passed its sheet handlers as closures over state — `acting!.active` — and `acting` is
  null whenever the sheet is closed, which is almost always. Typecheck clean, lint clean, 748 unit
  tests green, and the screen was a hard crash on first open. Hand the value down from where it is
  known non-null instead of asserting it where it is not.
- **Android's `Intl` shortens September to "Sept", not "Sep".** Hermes ships different ICU data from
  Node, so a `[A-Z][a-z]{2}` month pattern that passes everywhere else fails on device — and
  `assertVisible` matches WHOLE text, so four letters simply do not match three. Same family as the
  currency-symbol rule above: anything formatted through `Intl` has to be seen on a device.
- **Storing progress as a POINTER invents rules the domain does not have.** Recurring occurrences
  were tracked with a single `next_run_on` cursor, which can express "handled up to here" and
  nothing finer — so occurrences had to be dealt with in order, acting out of order had to be
  forbidden, and future rows had to be made inert. Every one of those rules protected the storage,
  not the user. Occurrences are independent: approved is read from the LEDGER (a transaction carries
  its rule and its date, so its existence IS the approval) and dismissed from `recurring_skips`. A
  proposal is anything in range that appears in neither. When a model keeps forcing awkward rules,
  suspect the model.
- **A `Modal` is its own window and does NOT resize with the keyboard.** Android's `adjustResize`
  shrinks the app's window, which is why an ordinary screen can just scroll clear — a bottom sheet
  keeps its full height and everything near its foot stays underneath the keyboard, however hard the
  content scrolls. Lift it by hand with `useKeyboardHeight` from `layout.ts`, and listen to
  `keyboardDidShow`, never `keyboardWillShow`: Android only fires the `Did` events, so a `Will`
  listener reports zero on the one platform that needs it. The flow has to TYPE into the field and
  then assert the button below it is still visible; asserting the field exists proves nothing.
- **A bottom sheet's foot is underneath the navigation bar — every sheet is a `SheetPanel`.** A
  `Modal` is drawn edge to edge, and each sheet padded itself with a fixed `pb-8`. With gesture
  navigation that is invisible; with the THREE-BUTTON bar, the last picker row, "Remove limit" and
  "Repeat this" sat under Back/Home/Recents and a tap on them hit the bar. All fourteen sheets had
  it at once and every flow passed locally, because the test AVD used gestures — it took a runner's
  emulator to show it. `SheetPanel` adds the inset in one place (and `lift` for the keyboard, ON
  TOP of the inset — the keyboard height leaves the nav bar out); `sheet-panel.test.ts` fails a
  sliding `Modal` that does not use it. Check a sheet with
  `adb shell cmd overlay enable com.android.internal.systemui.navbar.threebutton`. Same family on
  the flow side: a bare `tapOn: "Home"` matches the nav bar's Home KEY — scope text taps on common
  words to the sheet with `childOf`.
- **The moment a row can point at a FILE, the backup stops being the database.** Attachments live
  on disk with only their names in `attachments`, so copying `peace.db` alone restores a ledger
  whose every receipt is a broken thumbnail — on the one day a backup is being used at all. A
  backup is now a zip: `peace.db` beside an `attachments/` folder, which keeps the property that
  made it a bare `.db` in the first place (unzip it anywhere and the data is there without this
  app). Old `.db` backups still restore: `openBackupPayload` decides container-or-database by
  reading the bytes, in ONE place, so the file restore, the Drive restore and the backup check
  cannot drift apart. Ask what else refers to a file before adding the next thing that does.
- **A truncated zip still unzips.** The entries that survived read back perfectly, so nothing
  downstream notices that half the receipts are gone — and restoring it would delete the originals
  and report success. The manifest records how many attachments were packed and `readContainer`
  CHECKS it, which is what makes the loss visible before anything is deleted. Any container format
  needs a count that is verified rather than trusted.
- **A new TABLE is required in the APP and optional in a BACKUP.** Restore's table list was doing
  two jobs with one array — which tables to copy, and which tables a file must have to BE a Peace
  backup — so adding `tags` and `transaction_tags` to it (correctly: a table absent from that list
  is copied by nothing) made every backup written before tags shipped come back as "This file is
  not a Peace backup — it is missing tags, transaction_tags". A backup is OLDER than the app far
  more often than it is newer, and the person reading that sentence is by definition someone whose
  data is already gone. The rule is the one `copyFromBackup` has always applied to columns, one
  level up: what the backup does not have, it could not have had. Only the tables migration 0000
  created identify a backup; every later one is copied when present and left empty when absent —
  never kept from the outgoing ledger, or the restored records would be wearing somebody else's
  labels. `restore-core.test.ts` checks both halves against `drizzle/` itself, so the next
  migration cannot get this wrong by hand.
- **Attachments are content-addressed (`<sha256>.<ext>`), and that is three rules in one.** The
  same receipt attached twice is one file; a name a file manager supplied never reaches the disk or
  the archive (`../../evil.jpg` is the classic zip escape); and a file cannot change under its own
  name. Never store a picked filename as a path — keep it in `original_name` for display only.
- **A row and its file are not one thing.** Two records can share one receipt — a purchase and its
  refund, an invoice split across two categories — so deleting a row must NOT delete the file, or
  removing a receipt from one record silently blanks it on the other. `orphanedFiles` in
  `repo/attachments.ts` is the only thing allowed to decide a file can go, and it answers by asking
  the ledger what it still refers to rather than by bookkeeping.
- **The safety copy has to hold everything the restore replaces, files included.** Restore sweeps
  the files the incoming ledger does not mention, which is correct and would otherwise destroy the
  OUTGOING ledger's photos — so "undo" would hand back rows whose files had just been deleted while
  the screen still called the restore undoable. The pre-restore copy is a container for exactly
  that reason. Same family as the fixed-name rule above it: a recovery path that quietly loses part
  of what it promised is worse than none.
- **The record does not exist when the photo is taken.** You open the record screen, photograph the
  receipt, and only then type the amount — so there is no transaction id for most of the time the
  screen is open. Bytes are written immediately (the camera leaves its output in a cache Android may
  reclaim, and losing a photo somebody just took is unforgivable); ROWS wait for the save, so
  backing out leaves the ledger untouched like every other field. The file left behind is collected
  by the orphan sweep on launch — a cost paid in bytes, not in receipts.
- **The camera is Peace's own viewfinder, and it runs only while it is shown.** The camera button,
  holding + and the Receipt shortcut turn the notes field into `components/inline-camera.tsx`
  (expo-camera); one press of the shutter attaches the photo with no confirm step — the thumbnail
  is the confirmation and its ✕ the undo. Opening a record never starts it (Android lights its
  camera dot and the battery pays), and it closes when the app leaves the foreground. "Camera app"
  inside it is the old `launchCameraAsync` path, kept for night mode and for a phone where the
  preview fails. expo-camera is configured with `recordAudioAndroid: false` and
  `barcodeScannerEnabled: false` (built from source, see `package.json`): the camera has no reason
  to hear anything — `RECORD_AUDIO` exists for voice input alone, through `expo-audio` — and the
  barcode scanner is ML Kit we do not use. The
  emulator's camera is a test pattern and its stills come out black — a flow can prove the shutter
  attaches something, only a phone can show the picture.
- **Downscale a photo before it is stored, never at render time.** A 4MB camera JPEG that reaches
  the disk is 4MB in every backup made from then on. 1600px at quality 0.7 still reads a total and
  a date, and is the difference between a year of receipts weighing 20MB and 400MB — which is the
  difference between a weekly Drive backup that works and one the user switches off. Failing to
  shrink must not fail the attach: store the original and let the size guard catch it.
- **`resize({ width })` constrains the WIDTH, and a receipt photo is portrait.** Pinning the width
  to 1600 turns a 1200x1800 photo into 1600x2400 — an UPSCALE, produced by the function whose only
  job is to make the file smaller, and completely invisible on screen because a bigger file looks
  exactly like a smaller one. Measure first, cap the LONG edge, and never resize something already
  under the cap. `resizeTarget` in `lib/attachment.ts` is pure and tested for exactly this reason;
  the same trap waits in any "max dimension" API that takes one named axis.
- **An HTTP status is not a diagnosis — read the error body.** Gemini answers an INVALID API KEY
  with **400 INVALID_ARGUMENT**, not the 401 or 403 every instinct expects, so mapping on the
  status alone told someone whose key was wrong to go and check their model name. Google puts the
  truth in `error.details[].reason` (`API_KEY_INVALID`, `SERVICE_DISABLED`, …) and its own
  `error.message` is usually better than anything you would invent — pass it through. Only a run
  against the real API finds this; a mocked 401 passes happily forever.
- **What a model reads is APPENDED to the note, never assigned over it.** `setNote(filled)` meant
  photographing a receipt after typing "lunch with Sara" threw the typing away — silently, while
  the user was watching the amount appear and had no reason to re-check a field they had already
  filled in. A reading is a suggestion; what a person typed is the record, so it stays at the top
  and the reading goes underneath. `noteWithReading` in `src/lib/note.ts` owns this, and also
  leaves blank lines above a reading when nothing has been typed yet — a comment belongs at the
  beginning, where the list shows it, and tapping before the first character of a text block is
  fiddly on a phone. It leaves NO room at `tight` density: that note field is a single 44px line,
  where blank lines push the text out of the only visible one and the field reads as empty at the
  moment it was filled. Reading the same receipt twice must not stack two copies of it, and a
  reading that found nothing must not clear the note.
- **The model is a typist, not an accountant.** Everything an LLM returns is text somebody typed
  badly: range-check it, drop what does not survive, and never let it reach the ledger directly.
  Ask for STRUCTURED OUTPUT (`responseSchema` + `responseMimeType`) so the reply is fields rather
  than prose — parsing prose with a regex works on the receipts you test with and eventually reads
  the wrong figure off one you did not. Keep a partial reading: a receipt whose date is unreadable
  but whose total is clear still saves the typing, and refusing the whole thing over one junk field
  throws that away. `temperature: 0`, because the same photo read twice must not give two totals.
- **A NotificationListenerService writes to DISK, never to JavaScript.** A bank message arrives at
  two in the afternoon while the app is closed, and there is no React context to hand it to — an
  event emitter drops it silently, which is the one outcome that makes the feature useless. Captures
  go to a small bounded native store the app drains on launch, exactly as the Drive backup catches
  up. Three more things that only a device shows: `android:exported="true"` is REQUIRED for the
  system to bind it (guarded by `BIND_NOTIFICATION_LISTENER_SERVICE`, which no ordinary app holds),
  the module's own `AndroidManifest.xml` merges into the app's so no config plugin is needed, and
  `adb shell cmd notification allow_listener <pkg>/<cls>` grants access without touching the UI.
- **Read `EXTRA_BIG_TEXT` before `EXTRA_TEXT`.** `EXTRA_TEXT` is the collapsed one-line form and is
  truncated; the big-text extra carries the whole message whenever the poster used `BigTextStyle`,
  which messaging apps do. Reading only `EXTRA_TEXT` silently loses the half of the message with
  the amount in it — and it looks like the model misreading rather than the app under-reading.
- **The same words are not the same message.** Captures were identified by sender and body, so a
  second coffee worded like the first was dropped with nothing on screen to say so. The identity is
  sender, body and the time `MessagingStyle` gives the MESSAGE, which survives a re-post; the
  notification's own posted time does not. Words alone are the fallback for an app that gives no
  times, and for rows from before 1.43.1. The same list holds arrivals folded into one post, so
  `CaptureStore` takes everything newer than the last message seen from that sender.
- **A queue gated on something optional must say it is gated.** Bank captures sit `pending` until
  there is an API key to read them with, and nothing anywhere said so while messages piled up behind
  that — the app silently doing nothing, which is the failure it is least allowed to have. Count
  what is waiting and name what is blocking it.
- **A native service that captures in the background needs THREE triggers, not one.** Launch and
  foreground are the obvious two, and they leave the case that actually gets noticed: a message
  arriving while somebody is looking at the screen it belongs on, producing nothing until they
  navigated. The third is the native side SIGNALLING the capture — and the capture store itself is
  the channel, since the service and the module share a process, so a `SharedPreferences` change
  listener sees the write with no static holder and no reference back into the React context. Hold
  that listener in a FIELD: `SharedPreferences` keeps only a weak reference, so an inline lambda is
  collected at the next GC and the events stop silently.
- **Anything a screen reads once cannot learn about an answer that arrives later.** Reading a
  message is a network round trip, so it lands seconds after every screen has drawn. A per-screen
  query left the row invisible until something else forced a re-render; the inbox is a store, like
  settings — SQLite is the truth and the store is what repaints every screen. The same applies to
  whatever UNBLOCKS the work: saving the API key has to kick the catch-up, or adding a key appears
  to do nothing.
- **A notification is stamped with the moment it arrived; never ask a model for the date.** A bank
  alert lands when the money moves, and Android records that to the second — so the exact answer is
  already in hand. Reading "13/08/2026" out of the text instead invites the one mistake nobody can
  spot afterwards, because that string is a valid date under two conventions and both look right.
  Do not even ask for it: a field the model returns and the app ignores is a field somebody will
  eventually wire up.
- **Cash out of a machine is a TRANSFER, and getting it wrong double-counts.** Money leaving a
  bank at an ATM has not been spent — it is spent later, one purchase at a time. Filed as an
  expense it is counted twice, so the month reads high and the cash account never fills, and both
  halves look individually plausible. The bank reader asks for `withdrawal` as its own field and
  the record screen opens as a transfer into the first cash account. Only an explicit `true`
  counts: a model answering `"yes"` has not said it, and wrongly calling a purchase a transfer
  hides it from every spending total there is.
- **The installed build is routinely AHEAD of the newest release.** PR builds are the normal way
  this app reaches a phone, and they are not releases — build 121 sat against release 117 for a
  week. So the update check compares `>`, never `!=`: the obvious version would have nagged
  constantly to install a DOWNGRADE. Compare BUILD NUMBERS out of the tag (`v1.2.0+build.117`),
  never the semver, which has repeated across five separate releases; and treat a build number of
  zero as "no answer", because a dev build reports whatever the dev server last evaluated and
  would otherwise claim an update forever.
- **A queue that reports once reports nothing.** Reading bank messages is one network round trip
  each, and reloading the store after the LOOP meant the first four of five sat finished and
  invisible for as long as the slowest took — the app holding answers it already had. Report after
  each item. A deferred item is not progress: it stays pending, its row keeps spinning, and
  announcing it repaints the screen to say nothing changed.
- **An affordance whose save path does not exist is worse than a missing feature.** Turning the
  "spent abroad" control on for editing looked like a one-word fix — delete `&& !existing` — and
  would have shipped a control that silently did nothing, because a foreign purchase writes the
  charge AND the card's commission through `createCardPurchase` and `updateRecord` has no such
  branch. What editing needed was to SEE the original amount, which the row has stored all along
  and displayed nowhere. Before enabling a control on a new path, follow it to the write.
- **Anything that calls the real Gemini API spends the owner's money — run it only when asked.**
  The live jest suite and `.maestro/live/` are opt-in by construction (no key file, no run), and
  must stay out of `npm test`, `npm run e2e` and CI. Iterate on flow STEPS with the key-less flows
  and on prompts with the scripted model in `engine.test.ts`; spend a live run once the change is
  ready, and say beforehand that it will cost something.
- **The assistant's model never writes an amount — it CITES one.** Every amount a tool returns is
  registered in a `FigureBook` and handed over as `{"amount": 1240.5, "cite": "{{t41f3}}"}`; the
  reply writes the token and the screen renders it through `useMoney`. Typed prose figures would be
  the one amount left legible while the header says amounts are hidden, and the one sum the model
  did itself. `maskStrayFigures` masks anything money-shaped it typed anyway, failing closed; the
  live suite asserts the reply carries the cited figure and NOT the typed one.
- **The assistant gets tools, never SQL.** Each tool wraps a repository function, so transfers,
  corrections and refunds are counted by `predicates.ts` like every screen. A model with SQL writes
  `SUM(amount_minor) WHERE category = 'Fuel'` — and every rule above about sides and exclusions
  comes back as a plausible wrong number. A new question means a new tool or a new argument.
- **Every assistant write is a proposal: `prepare` changes nothing, `apply` runs after a tap and
  validates AGAIN.** A proposal can sit for a week while the ledger moves under it. A delete asks
  twice and offers Undo with the rows' tags and attachment rows, captured before the cascade ate
  them. Refused-before-shown writes go back to the model as errors and never become a card.
- **When the assistant needs many steps, a TOOL is missing — never add a step cap.** An emergency-fund
  question hit the old 8-step limit because no tool could exclude a category, average per category,
  or produce a derived amount — and since amounts must be CITED, the model kept calling tools hoping
  one would hand it the number. **And not a special tool per question either** — a
  `spending_profile` tool answered that one and was removed in review, because a tool for every
  question that takes many calls never stops growing. The fix is GENERAL: `summarize` queries with
  category include/exclude lists, a second grouping (`then_by`) and monthly averages over whole
  months, and `calculate` does dimension-checked arithmetic over cite tokens in one batched call
  (minor units, rounded half away from zero). The question takes three steps and an engine test
  asserts it. Stop is the user's brake.
- **Replay Gemini's turns VERBATIM.** Thinking models put a `thoughtSignature` on function-call parts
  and reject a history that loses it — which only shows up on those models, in multi-step turns. The
  stored row IS the `Content` received; the screen is derived from it, never the other way round.
- **On an edge-to-edge Android, `adjustResize` no longer resizes the window.** The first device run
  typed a question into a composer hidden under the keyboard. A screen with an input at its foot pads
  itself by `useKeyboardOverlap` — measured from the keyboard's top edge, because
  `endCoordinates.height` leaves out the nav bar beneath it (the composer came to rest one nav bar
  under the keys). Anything ABSOLUTELY positioned ignores that padding: the Undo snackbar sat under
  the keyboard until it was offset by the same overlap.
- **Streaming needs `expo/fetch`; React Native's own `fetch` buffers the whole body.** Built on the
  wrong one, a streamed reply arrives all at once at the end — correct, tested, and not streaming.
  Three more traps live in `SseParser` and `mergeParts`: a network read can end between `\r` and
  `\n` (normalising each piece alone makes a blank line and splits an event's JSON); a thinking
  model's `thoughtSignature` can arrive on a final EMPTY text part, so joining text fragments must
  never drop it; and the assembled turn goes through the same `extractTurn` checks as an
  unstreamed one, or a stream cut off by `MAX_TOKENS` gets executed. While a reply streams, an
  unfinished `{{cite` is held back (`streamingVisible`) rather than shown raw.
- **jest-expo replaces `fetch` with Expo's, which does nothing useful under Node.** A request made in
  a test comes back with `status: undefined` and reads as "Gemini refused the request (undefined)".
  The live suite uses a `node:https` fetch of its own; unit tests inject `fetchImpl`.
- **A selection cannot cross a view boundary, so a reply is ONE native text view.** Rendering a
  reply as a `<Text>` per paragraph made every block selectable and stopped every selection at the
  paragraph's edge — on any device, not an emulator quirk. `react-native-enriched-markdown` in its
  `commonmark` flavour paints the whole document into a single `TextView` with spans, which is how
  native chat apps do it. Consequences: the renderer draws MARKDOWN, not our components, so cite
  tokens are resolved into it first by `toDisplayMarkdown` (through `useMoney`, so the mask is in
  the text before any selection or Copy can reach it — amounts are backslash-escaped, which is why
  "Copy as Markdown" is turned off); and the coin cursor cannot be a React component trailing the
  text. It is an inline image with the reserved address `peace://cursor`, drawn and animated by
  **`patches/react-native-enriched-markdown+1.1.1.patch`** (applied by `patch-package` on
  postinstall, which `npm ci` runs). The library is pinned EXACTLY because of that patch: bumping
  it means regenerating the patch against the new `ImageSpan.kt`, and a patch that fails to apply
  fails `npm ci` loudly rather than shipping a reply without its cursor. The cursor redraws itself
  with `postInvalidateOnAnimation` from inside its own `draw`, so it costs frames only while it is
  on screen. Its code-highlighting and maths extras are opted out in `package.json`
  (`"enriched-markdown"`) — they download ~200MB of native dependencies nothing here uses.
- **Voice is audio straight to Gemini, never Android's speech recogniser.** Testers speak Arabic and
  English in one sentence, and the platform recogniser hears one language per session — half of
  "دفعت 300 Uber" is noise to it. One request with the clip inline (`readVoice`) hears both and
  returns the record's fields, under the receipt's discipline: structured output, temperature zero,
  names matched against the ledger's own, a relative date ("yesterday") dropped if it lands in the
  future or over a year back, and nothing written until the person saves. The prompt is given
  TODAY with its weekday — without it "Thursday" is counted from the model's training date.
  **Penny gets TEXT, not the clip** (`transcribe`): her history is replayed verbatim every turn, so
  a clip in it would be re-sent with every later question, stored and backed up — and the words
  land in the composer where a misheard name is fixed before she acts on it. **The mic is open only
  while it is shown** (`state/voice.ts`): started by a tap, capped at a minute natively as well as
  in JS, CANCELLED (not sent) when the app leaves the foreground or the screen unmounts, and the
  file is deleted the moment it has been read, whatever the request did. Only a blank new record
  offers the mic — an edit, refund, repeat or bank message arrives filled in to be confirmed, and a
  clip would overwrite what it came for. The emulator's microphone is silence: a flow can prove
  the panel opens and closes; only a phone, and a real voice, proves what is heard.
- **The app lock is the PHONE'S lock, and it fails OPEN.** No Peace PIN: there is no account to
  reset one through, so a forgotten PIN would lock somebody out of the only copy of their ledger.
  And the setting travels in backups, so a ledger restored onto a phone with no screen lock arrives
  with the lock on and nothing that could satisfy it — `lockActive` treats that as off and Settings
  says "Paused". Removing a phone's screen lock needs the very credential the prompt asks for, so
  failing open gives nothing away. Three traps in `components/app-lock.tsx`: Android's own prompt
  PAUSES the activity, so a departure recorded while `prompting` would relock the instant it
  unlocked; the lock is decided on return, after Android has already drawn the last frame, so a
  curtain goes up as the app LEAVES or the ledger flashes before the lock; and a bottom sheet is its
  own window, which is why the lock screen is a `Modal` too. The recent-apps preview is blanked by
  `modules/recents-privacy` (`setRecentsScreenshotEnabled`, Android 13+) — never `FLAG_SECURE`,
  which would also block the screenshots people take on purpose. The prompt cannot be screenshotted
  (it is a secure window): read it with `uiautomator dump`. `npm run e2e:lock` sets a device PIN,
  runs `.maestro/lock/`, and always clears it, because `app-lock.yaml` asserts a phone with none.
- **CSV import reads ONE format: Peace's own export.** No column mapping and no per-app presets —
  people adjust their file once, against `/import/` on the site, and the planner
  (`lib/import-csv.ts`) stays a pure function with a test per rule. Three of those rules exist
  because the obvious version is silently wrong: the `type` column decides the side and the amount
  gives only its SIZE (a refund is a positive expense, and a hand-written "50" lunch is the same as
  the export's "-50.00"); dates are `YYYY-MM-DD` only, because `03/08/2026` is two valid dates; and
  amounts are parsed strictly, never through the keypad's `parseAmountToMinor`, which drops commas
  and truncates decimals. **The export and the import are one contract**: `imports.test.ts`
  exports a ledger, imports it into a fresh one and demands the second export be byte-identical —
  which is how the export's unordered tags (`group_concat` ignores an `ORDER BY` beside it) and its
  missing home value for foreign records were found. Add a column to one and the round trip says
  whether the other kept up. Every imported row carries `import_id`, and the `imports` row lists
  what the file CREATED, so Undo removes the batch and only those accounts, categories and tags
  nothing has used since. A new column on `transactions` also broke `restore-core.test.ts`'s
  old-backup fixture — drizzle names every column it knows in an insert — so fixtures for an OLD
  schema are written in raw SQL with the columns that schema had.
- **A colour on screen comes from the ACTIVE theme — a class name, or `useTheme()`, never the
  table.** Four themes live in `src/constants/themes.js`; Tailwind colours are CSS variables that
  `ThemeRoot` (`src/state/theme.tsx`) sets at the root, so `bg-surface` needs nothing. A colour as
  a VALUE (SVG fill, navigator option, icon `color`) is `const palette = useTheme()` inside the
  component — a module-level copy is invisible to the React Compiler and stays the old theme's, the
  same trap as `usePeriodLabel`. `no-static-colours.test.ts` fails a UI file that imports the table.
  Three things that bit while converting: an icon on a CATEGORY colour is `#FFFFFF`, never `ink`
  (near-white in Ledger, dark brown in Paper); a light theme's `raised` is DARKER than `surface`,
  so "one step lighter" is not what it means; and a `Switch` takes `useSwitchColors()`, because an
  `ink` thumb is a dark blob in a light theme. **Every theme is checked by `theme.test.ts`** —
  contrast for text and accent, and income against expense under simulated colour blindness — so a
  new theme or a nudged hex has to pass numbers, not an eye. Android's own dialogs follow the theme
  through night mode (`Appearance.setColorScheme`) and day/night colour resources from
  `plugins/with-native-theme.js`. An install from before themes has no row and reads **Ledger**;
  only a first launch writes `system`. **Flows run in whatever the emulator's night mode picks** —
  a fresh install follows the phone — so the test AVD, in light mode, runs the suite in Paper.
- **A launcher shortcut is a deep link, and it must name its package.** Both flavors register the
  `peace` scheme, so a bare `peace://record` on a phone with the GitHub and the Play build opens a
  chooser, or the other app. `plugins/with-shortcuts.js` writes `targetPackage` from the id being
  built. The root layout's `anchor: '(drawer)'` is what puts Records under a linked screen; without
  it Save and Back close the app. Test one with `adb shell am start -a android.intent.action.VIEW -d
  "peace://record?startAs=income" -n dev.merope.peace.oss/.MainActivity`.
- **The home-screen widgets (Budget, Balance, Quick add) draw a SNAPSHOT; they never read the ledger.** Android renders them in
  the launcher with no JavaScript running, so `src/state/widget.ts` writes ready-made, already
  masked text (`src/lib/widget.ts`, tested) whenever the app goes to the background — every ledger
  change happens in the app, so leaving it is when there is something new to show. The native side
  (`modules/home-widget`) only answers what changes while the app is closed: the month ending
  (then it shows "Open Peace to update", never last month's figures as this month's) and the days
  left, redrawn by one inexact alarm at local midnight. App lock on = no figures at all. Colours are
  white drawables tinted with `setColorFilter`; on Match phone Android 12+ gets both palettes
  (`setColorInt`) and flips with dark mode by itself. Custom fonts do not load reliably in a
  widget, so the wordmark is a pre-drawn white PNG. **Only RemoteViews' allowed classes inflate**:
  a plain `<View>` spacer made the whole Balance widget "Can't load widget" — use a FrameLayout,
  and check `adb logcat | grep AppWidgetHostView` when one will not load. The Balance widget is
  drawn per id and picks its layout from that widget's own height: one row tall is
  `peace_widget_balance_compact`, taller is the full layout with as many accounts as fit. A
  compact layout must still contain every id the renderer paints (a hidden one will do), or
  RemoteViews fails the whole widget. **A FORCE-STOPPED app's widgets show a grey
  placeholder after a theme or dark-mode change** until it is opened — Android, not a bug; do not
  force-stop when checking one. Place one on the emulator by long-pressing the home screen ›
  Widgets › search "Peace".
- **A glyph is not a label.** TalkBack reads `÷` as "division sign", `✓` as "check mark" and a colour
  swatch as just "button", so anything drawn as a symbol carries an `accessibilityLabel` in words
  (`flowKeySpoken`, `OP_SPOKEN`, `SWATCH_NAMES`). A row that reads as one fact — a category, its
  amount, its share — is ONE accessible element with one sentence, and that sentence goes through
  `useMoney` like the figures it describes. Large text is checked with `adb shell settings put
  system font_scale 2.0` (and reset to `1.0` after): `densityForHeight` takes the font scale, and
  text sharing a fixed row (tab labels, keypad digits) caps its growth with `maxFontSizeMultiplier`.
- **On a tablet or an unfolded foldable the app ROTATES, whatever the manifest says.** Android 16
  ignores the portrait lock on screens 600dp and wider for apps targeting SDK 36. The root layout
  centres everything in a column at most `CONTENT_MAX_WIDTH` (640dp) wide with the ground at the
  sides, and `SheetPanel` caps sheets the same way, because each is its own window. Phones are
  narrower than the cap and see no change. Check with `adb shell wm size 1600x2560`,
  `wm density 320`, `wm user-rotation lock 1` — and `wm size reset`, `wm density reset`,
  `wm user-rotation free` afterwards.
- **Every change that ships bumps `version` in `app.json`** — patch for a fix, minor for a
  feature, in the same PR that does the work. See **Versioning** above for why the release tag
  makes this load-bearing rather than tidy.
- **Schema changes go through drizzle-kit.** Edit `src/db/schema.ts`, run `npm run db:generate`,
  commit the generated `drizzle/` files. Never hand-edit a migration that has shipped.
- **Native module added? The Expo Go client is no longer enough** — a dev build is required
  (`npx expo run:android`). Pure-JS changes hot-reload as usual.

## Layout

```
src/app/         Expo Router routes (file-based) — tabs under (drawer)/(tabs),
                 stack screens (settings, tags, recurring, search) at the top level
src/components/  shared UI
src/db/          drizzle schema, client, migration provider
src/lib/         pure logic — this is where unit tests live
src/assistant/   the chat assistant: tools, engine loop, cited figures, charts, report HTML
drizzle/         generated migrations (committed)
.maestro/        E2E flows (`live/` needs a Gemini key and runs via `npm run e2e:live`)
scripts/         emu-up.sh, screenshot.sh, e2e-live.sh
```

## Known environment constraints

### Memory — read this before any native build

WSL2 defaults to 50% of host RAM. `C:\Users\Ahmed\.wslconfig` raises it to 11 GB (of 16 GB);
that file only takes effect after `wsl --shutdown` from Windows. If `free -h` shows ~7.6 GB
total, the config has not been applied and everything below is much tighter.

Rough working-set sizes: qemu/emulator ~3.7 GB, Metro ~3 GB (cold bundle), Gradle daemon ~2 GB,
plus ninja's C++ compilers (see below). Three of those at once will not fit in 7.6 GB.

Three separate OOM kills were hit while setting this up, each with a different cause:

1. **Gradle daemon + a separate Kotlin daemon.** Kotlin compilation spawns its *own* ~2 GB JVM
   by default, and it lingers for 2 hours after the build. Fixed in `~/.gradle/gradle.properties`
   with `kotlin.compiler.execution.strategy=in-process`. If a build dies mysteriously, check for
   a stray `KotlinCompileDaemon` process first.
2. **ninja's C++ compilers during `:app:buildCMakeDebug`.** Reanimated and worklets compile
   native code, and ninja defaults its job count to `nproc` (16 here) — 16 concurrent compilers,
   each a few hundred MB, none of them governed by any Gradle heap setting. Fix: run Gradle under
   `taskset -c 0-3`, which caps the affinity the whole process tree derives its job count from.
   With that, a clean debug build takes ~2 min.
3. **Emulator + Metro doing a cold bundle.** Cold bundling of ~1900 modules peaks around 3 GB.
   A warm Metro cache re-bundles the same tree in ~3 s, so this only bites on the first run.

Safe order for a native build: stop the emulator → build → start emulator → `adb install`.

- iOS cannot be built or run here. iOS output requires EAS cloud builds.
- The emulator needs the `kvm` group (`sudo usermod -aG kvm $USER`, then restart WSL).
