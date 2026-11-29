# CreditSetu Design System (ui-v3)

The single source of truth is [`frontend/src/design/tokens.css`](./frontend/src/design/tokens.css).
Every colour, font, space, radius, shadow and motion value used in the app is a
CSS custom property declared there. Raw hex, `rgb()` or `hsl()` values anywhere
else fail the build (`npm run lint`).

## Themes

| Theme | Selector | Default for |
| --- | --- | --- |
| day | `:root, [data-theme="day"]` | Applicant |
| night | `[data-theme="night"]` | Officer, Researcher |

The active theme lives on `<html data-theme="day|night">`, is user-toggleable
from the user dropdown, and is persisted in `localStorage` under
`creditsetu-theme`. When the visitor has never chosen a theme, the role default
is applied (Applicant → day, Officer / Researcher → night).

## Density

Density is orthogonal to theme and lives on `<html data-density="comfortable|compact">`.
It only changes control sizing and body type — never colour.

| Density | Default for | `--control-h` | Body | Control text |
| --- | --- | --- | --- | --- |
| `comfortable` | Applicant (day panel on `/design`) | `48px` | `17px / 1.6` | `16px` |
| `compact` | Officer, Researcher (night panel on `/design`) | `36px` | `14px / 1.5` | `14px` |

Inputs, selects, buttons, tabs and switches all size from `--control-h` and use
the `12px` `--control-radius`. Both densities are rendered side by side on
`/design`, each panel with its own density toggle, so a control can be compared
at 48px and 36px without leaving the page.

## Colour tokens

### Day

| Token | Value | Role |
| --- | --- | --- |
| `--bg` | `#F4F1FB` | page background |
| `--surface` | `#FFFFFF` | cards, menus, inputs |
| `--surface-2` | `#F8F6FD` | subtle fills, table header |
| `--border` | `#E4E0F2` | decorative dividers only |
| `--border-strong` | `#7D7899` | **control / input borders (≥ 3:1)** |
| `--ink` | `#14112B` | primary text |
| `--ink-muted` | `#55506F` | secondary text |
| `--ink-subtle` | `#6A6585` | captions (12px), placeholder |
| `--accent` | `#5B3DF5` | primary action, focus ring |
| `--on-accent` | `#FFFFFF` | text on accent |
| `--accent-soft` | `#ECE7FF` | selected rows, soft highlights |
| `--cyan` | `#0A7C99` | data accents on surface |
| `--pink-soft` | `#F9D5F0` | decorative highlight |
| `--approve` / `--approve-bg` | `#0F7B4F` / `#E3F6EC` | approve status |
| `--refer` / `--refer-bg` | `#8F5200` / `#FFF1D6` | refer status |
| `--reject` / `--reject-bg` | `#B42318` / `#FDE8E6` | reject status |
| `--nav-pill` / `--on-nav-pill` | `#14112B` / `#FFFFFF` | inverse surfaces |
| `--aurora` | two radial gradients | decoration only |

### Night

| Token | Value | Role |
| --- | --- | --- |
| `--bg` | `#0A0E1F` | page background |
| `--surface` | `#121830` | cards, menus, inputs |
| `--surface-2` | `#1A2142` | subtle fills, table header |
| `--border` | `#27305A` | decorative dividers only |
| `--border-strong` | `#6A75B8` | **control / input borders (≥ 3:1)** |
| `--ink` | `#EEF1FF` | primary text |
| `--ink-muted` | `#A9B1D6` | secondary text |
| `--ink-subtle` | `#8F98C2` | captions (12px), placeholder |
| `--accent` | `#8B7BFF` | primary action, focus ring |
| `--on-accent` | `#0A0E1F` | text on accent |
| `--accent-soft` | `#232A55` | selected rows, soft highlights |
| `--cyan` | `#35D0F5` | data accents on surface |
| `--approve` / `--approve-bg` | `#4ADE9A` / `#0F2E26` | approve status |
| `--refer` / `--refer-bg` | `#F5B94A` / `#33260B` | refer status |
| `--reject` / `--reject-bg` | `#FF8A80` / `#3A1517` | reject status |
| `--nav-pill` / `--on-nav-pill` | `#EEF1FF` / `#0A0E1F` | inverse surfaces |

`--pink-soft` and `--aurora` are not redefined in night; they inherit their day
values and remain decoration only. `--bg`, `--surface`, `--surface-2`,
`--border` and `--border-strong` are the only values that may sit under text.

### Contrast contract

`scripts/check-contrast.ts` parses both themes and exits non-zero when:

- any listed text/background pair is below **4.5:1**, or
- `--border-strong` against `--surface`, `--surface-2` or `--bg` is below **3:1**.

It is part of CI (`npm run check:contrast`).

Rules that follow from the palette:

- Text on `--accent-soft` **must** be `--ink`. Accent text on accent-soft is only
  4.2:1 in night, so it is banned. Use `--accent` text on `--surface` instead.
- `--border` is decorative and must never be the only boundary of an input or
  control; those use `--border-strong`.
- `--cyan` is safe as text on `--surface` (4.8:1 day) but not on `--bg`; use it
  for data marks (sparklines, gauges) or on surface cards.
- Aurora gradients are allowed only on the page background and hero cards,
  never behind body text.
- Status pairs (`--approve`, `--refer`, `--reject` with their `-bg` partners)
  always travel together and always carry an icon. Colour is never the only cue.
- Disabled controls may reduce opacity; they are exempt from contrast checks but
  must still expose `disabled` / `aria-disabled`.

## Typography

Self-hosted with `@fontsource`; there is no CDN request.

| Use | Font | Weights |
| --- | --- | --- |
| Headings, big numerals | Sora | 600, 700 |
| UI / body | Inter | 400, 500, 600, 700 |
| Indic fallbacks | Noto Sans Devanagari / Tamil / Telugu / Kannada | 400, 600 |

- Numerals use `font-variant-numeric: tabular-nums`.
- Scale: `12 / 14 / 16 / 18 / 24 / 32 / 48 / 64` px (`--text-*`).
- Body size follows `[data-density]`: comfortable `17px / 1.6`, compact
  `14px / 1.5` (see **Density**).
- App-page `h1` is `--text-32` at every width (`typography.spec.ts` checks
  every route at 1440 / 1024 / 390). The **only** larger title is the login hero
  headline: `--text-64`, stepping to `--text-48` at ≤1180px and `--text-32` at
  ≤960px. Every page has exactly one `h1`, including loading and error states.
- Recharts tick labels use 12px, the smallest step on the scale.
- No text sits on the aurora: the login page is flat; the aurora only decorates
  behind surface cards (`.cs-hero`, `.cs-tile--hero`).
- Minimum text size anywhere: `12px`, and only for captions.
- Font stacks are `--font-display` and `--font-body`; never name a font family
  directly in a component.

## Layout primitives

| Token group | Values |
| --- | --- |
| Spacing | `--space-1…--space-16` = `4 / 8 / 12 / 16 / 24 / 32 / 48 / 64` px |
| Radii | `--radius-1…--radius-4` = `8 / 12 / 20 / 28` px, `--radius-pill` |
| Shadow (day) | `0 8px 30px rgba(20,17,43,.08)` (`--shadow`) |
| Shadow (night) | none; `1px` inset highlight `rgba(255,255,255,.06)` (`--shadow`) |
| Controls | `--control-h` (`48 / 36`), `--control-radius` (`12px`), `--control-font-size` |
| Motion | `150 / 250 / 400` ms, `--ease: cubic-bezier(.2,.8,.2,1)` |
| Reduced motion | all motion tokens collapse to `0ms` under `prefers-reduced-motion` |
| Focus | `2px` solid `--accent`, `2px` offset |

## Components

`/design` renders every component below in both themes. Implementations live in
`frontend/src/components/ui` and consume only `tokens.css` variables.

`Button` (primary / secondary / ghost / danger) · `Switch` (visible track,
44px hit area, labelled) · `Card` · `Pill` · `Badge` (approve / refer / reject,
status token pairs plus an icon) · `Input` · `Select` · `Tabs` · `Tooltip` ·
`Dialog` · `Drawer` · `Toast` · `Skeleton` (shimmer) · `EmptyState` ·
`Stepper` (2px connectors, 44px markers, horizontal and vertical) ·
`DataTable` (sticky header, keyboard rows) · `BandGauge` · `Sparkline` ·
`FactorChip` · `StepGoal` · `Popover` · `AvatarMenu` · `Coachmark` ·
`LanguageTile` · `WaterfallChart` · `CommandPalette` · `SyntheticStrip`.

### BandGauge

`BandGauge` replaces the old `Gauge`. Props: `value`, `low`, `high`,
`thresholds: { refer, approve }`, `domain = [0.55, 0.95]`, `ghost?`, `size`.

- Three labelled, tinted zones (refer · approve · reject) across the domain.
- A marker shows the current value; a lighter band shows the plausible
  `low…high` range; an optional dashed `ghost` marks the previous run.
- Dashed threshold ticks sit at `thresholds.refer` and `thresholds.approve`.
- The caption reads the range (`62–71`) or **“Too close to call”** when the band
  straddles a threshold. It never prints a single exact score percentage.
- Motion: 400ms sweep with a count-up; everything resolves instantly under
  `prefers-reduced-motion`.
- `explain` adds a **Why a range?** popover under the legend with applicant
  copy only (no developer notes, no single percentage). The shared `Popover`
  is at least `--popover-min-w` (280px) wide, at most `--popover-max-w`, opens
  below its trigger, flips above when there is no room, and shifts sideways to
  keep a 16px gap from both viewport edges. `gauge-popover.spec.ts` asserts all
  of this and compares element screenshots (per-platform baselines).

### Data components

`WaterfallChart` is a true waterfall: a **baseline** marker, one floating bar
per **signed contribution** (each starts where the previous ended, joined by a
dashed connector), and the **final value** marker. Labels are plain words
("raises 0.25", "lowers 0.16"; colour is never the only cue), contributions are
sorted by size and a long tail is folded into one "Other factors (n)" step. It is
plain HTML/CSS (no Recharts), one grid so every track shares the x scale, and a
container query stacks labels above bars in panes under 460px. Bars draw in
sequentially (transform + opacity, whole sequence < 400ms) through
`src/motion`; `data-state` goes `idle → running → ready` and
`data-waterfall-ready="true"` marks the settled chart for tests.

Recharts charts sit in a `.cs-chart__frame` with an explicit height and
`min-width: 0`; `ResponsiveContainer` gets `height="100%"`, `minWidth={240}`,
`minHeight={120}`. `charts.spec.ts` captures charts as element screenshots only.
`Sparkline` and gauge strokes are the only places an accent→cyan gradient is
allowed.

### Verdict wording

Two questions, two vocabularies (`VerdictChip`), never `PASS` / `FAIL` on screen:

| Kind | Labels | Meaning |
|---|---|---|
| Claim (`kind="claim"`) | **Verified** · **Not verified** · No result | The published sentence's executable check passes / does not pass against the stored results. |
| Fairness finding (`kind="finding"`) | **Gap detected** · **No gap** | The 95% interval for the group difference excludes / includes zero. A measurement, not a pass or fail. |

Each chip is a focusable trigger whose tooltip states the difference. On
phones the claims table stacks into one card per claim so the verdict is never
behind a horizontal scroll. `QuickRunChip` (“Quick run, under-powered”) marks
any research view backed by `reproduce --quick` (`source: "quick"`).

### Chrome and overlays

`Popover`, `AvatarMenu`, `Coachmark`, `LanguageTile`, `CommandPalette` and
`SyntheticStrip` are shown day and night on `/design`. `CommandPalette` opens
with `Ctrl/Cmd+K` (global only on the day panel to avoid two live handlers) and
renders inline so it inherits its panel’s theme. `Coachmark` can be anchored to
any control, is dismissible, and is positioned so it never covers the gauge.

`LanguageTile` shows a **Beta translation, pending native review** tag on every
non-English locale whose file says `meta.translation_reviewed: "pending"`
(`translationReview()` in `i18n.ts` reads it; nothing is hard-coded). English, the
source language, is `approved`. Header menus need no positioning overrides: the
collision-aware `Popover` keeps them inside the viewport at every width.

The Credit Passport's verification block has a **Check this code** button that calls
`/api/verify/{code}` and states the result in one line ("Matches a recorded decision:
band …, model …"), a `role="status"` region hidden in print. Applicant pages only ever
show the application linked to the logged-in demo persona; with nothing linked they show a
designed "No application is linked to you yet" state that names the persona, never another
applicant's data.

The consent tile's switches start from the newest recorded consent event. Each change is
recorded in the ledger at once (switches disabled while it saves) and a one-line
`role="status"` states the outcome: the defaults note before anything is recorded,
"Recorded in the tamper-evident ledger · <time>" in `--approve`, or "Not recorded: … Your
previous choice still stands." in `--reject`, with the switch reverted.

### Pictograms and logo

`pictograms.tsx` defines twelve 24px line pictograms in one 1.5px stroke style:
shop, phone recharge, rupee, stock boxes, calendar, shield, scale/fairness,
document, language, speaker, microphone and bridge.

The brand mark in `logo.tsx` (`SetuMark`) replaces the old “C” with a
three-arch bridge; a light and a dark cut are exported, and
`public/favicon.svg` is a static day-colour favicon. The glyph itself is
`--logo-arch` (`#FFFFFF`) in both themes.

### Futuristic finish

The finish is deliberately restrained:

- Day aurora appears only behind hero cards and the login backdrop — never
  behind body text.
- Night primary hover/focus gets a `24px` accent glow at `35%` (`--primary-glow`)
  and cards use a `1px` inset highlight.
- Accent→cyan gradient strokes are limited to the gauge and sparkline.
- Cards lift `2px` on hover.
- Every transition and animation is disabled under `prefers-reduced-motion`.

### Mobile header

At `390px` the applicant header shows the logomark only (brand text hidden below
`600px`); the pill nav is replaced by a menu button below `980px` that opens the
`Drawer` navigation. The officer/researcher sidebar collapses to icons below
`1180px` and is replaced by the same `Drawer` below `800px`. No shell variant
scrolls horizontally at `1440`, `1024` or `390`.

Accessibility baseline for every component: keyboard reachable, visible focus,
`prefers-reduced-motion` respected, status conveyed by icon + text, and no
contrast exceptions beyond the contract above.

## Motion

All motion goes through `frontend/src/motion` and every value is a token in `tokens.css`
(`--motion-fast/base/slow/page/stagger/chart/hero/shimmer`, `--motion-rise` 8px,
`--motion-lift`, `--motion-press`, `--ease`, `--ease-out`, `--ease-in-out`,
`--spring-snappy-*`, `--spring-gentle-*`). `src/motion/tokens.ts` mirrors them for JS and
`motion.test.ts` parses `tokens.css` so the two cannot drift. Only `transform` and `opacity`
animate. Budgets: UI motion < 400ms, chart draw-in <= 800ms, hero <= 1.2s.

- `MotionProvider` (root): `LazyMotion` with `domMax` in strict mode (a stray `motion.*`
  component throws), loaded synchronously: until features arrive `m.*` elements render their
  *initial* variant (opacity 0), so an async chunk risked invisible content. `src/motion` is
  the only module that imports `framer-motion` (it re-exports `m`, `AnimatePresence`,
  `LayoutGroup`; `motion.test.ts` fails on any other import).
- `useReducedMotionSafe()`: OS `prefers-reduced-motion` **or** the in-app **Reduce motion**
  switch (Accessibility popover, persisted) **or** `?motion=off` (kept for the tab session,
  for deterministic snapshots). It sets `<html data-motion="reduce">` (before React renders,
  so the first paint is already still), which zeroes every duration token and stops
  transitions and loops (the skeleton shimmer) in `motion.css`, and it sets Framer's
  `MotionGlobalConfig.skipAnimations`, so every Framer animation -- opacity included, and
  elements already on screen -- becomes an instant change. (`MotionConfig reducedMotion`
  alone only replaced transforms, read once at mount.)
- `useTabVisible()` / `installMotionPause()`: nothing animates in a hidden tab (CSS animations
  are paused; Framer Motion runs on rAF, which browsers stop).
- `presets.ts`: `fadeRise`, `crossfade`, `scaleIn`, `page` (220ms fade + 8px rise), `toast`
  (snappy spring), `sharedLayout` (gentle spring), `staggerDelay()` (siblings finish < 400ms).
- `Reveal`, `Stagger` / `Stagger.Item`, `NumberTicker` (officer counts only; one text node that
  ends on the exact API value), `ChartReveal` (a surface-coloured curtain slides away --
  transform only, driven imperatively so a chart mounted in a page's first render still
  animates -- then `data-chart-settled="true"` and a bubbling `cs:chart-settled` event),
  `Crossfade` (state changes; the leaving state is `inert` + `aria-hidden`, and becomes
  interactive again if it returns), `PageTransition` (AnimatePresence `popLayout` inside a
  `LayoutGroup`; the leaving page is `inert` + `aria-hidden` for its 150ms exit) and
  `SharedElement` (a `layoutId` element that travels between routes, position only, in
  `--motion-shared` 360ms; it reads the PAGE's presence, so a nested Crossfade cannot hide
  the page leaving, and is a plain element under reduced motion).
- `useLive(endpoint)`: EventSource with exponential backoff (1s, 2s, 4s ... 30s); after
  repeated failures it polls a JSON endpoint every 5s, paused while the tab is hidden and
  never more than one polling loop.
- Press and hover feedback and the focus ring (opacity + scale, same `--focus-*` tokens) live in
  `src/motion/motion.css`. The dev-only `FpsOverlay` renders with `?fps=1` in `vite dev` only.

Where it is applied:

- **Skeleton to content**: home, transparency and the queue table render one `Crossfade` root
  per state. The new state mounts at once (so "ready" effects such as focusing the tour or
  scrolling a deep link find their DOM) and fades in while the skeleton fades out, `inert` and
  `aria-hidden`, then the home tiles and transparency sections `Stagger` in (< 400ms total).
- **Charts**: reliability, drift and the queue histogram draw in behind `ChartReveal`; the
  waterfall keeps its own transform-only draw-in. All of them set `data-chart-settled` and
  emit `cs:chart-settled`. The queue histogram fills the height of its card.
- **Microinteractions**: buttons, tabs, density toggles and language tiles press to
  `--motion-press` (not when disabled); cards lift by `--motion-lift`; switch thumbs and
  tracks ease; the focus ring fades and grows in from `--motion-scale-from`. The ring is an
  outline on a pseudo-element sitting exactly on the control, so it never adds scrollable
  overflow. Hover colours change instantly: every colour, border and shadow transition was
  removed, and the goal, ladder and wizard progress fills animate `transform: scaleX()`
  instead of `width`.
- **Shared gauge**: the applicant gauge travels from the `/home` hero to `/result` (the real
  "My result" page, rendered from a per-identity cache on its first frame so the gauge exists
  to travel to; it skips its own sweep only when it truly arrived from `/home`).
- **`/design/motion`**: every preset and component with a Replay button and the token table;
  a dev-only `FpsOverlay` (`vite dev` + `?fps=1`).
- **Toast**: springs in with the snappy spring and fades out inside `AnimatePresence`.
- **Live queue**: `useLive("/api/stream/decisions")` with polling of `/api/portfolio/summary`;
  a badge says Live / Connecting / Updating every 5 s / Offline (not a live region). Decisions,
  overrides and the stream's resync summary refresh the queue silently (no skeleton),
  throttled to one refresh per second and paused in a hidden tab; polling compares a
  fingerprint (totals, pending refers, approval rate). KPI counts tick with `NumberTicker`.

## Shell

`AppShell` selects one of two chrome layouts from the session role:

| Role | Chrome | Default density | Default theme | Navigation |
| --- | --- | --- | --- | --- |
| Applicant | top bar | `comfortable` | day | Home / My result / Improve / Consent / Help |
| Officer | 248px sidebar + slim top bar | `compact` | night | Overview / Queue / Compare · Audit / Memo |
| Researcher | 248px sidebar + slim top bar | `compact` | night | Model / Fairness · Claims / Audit (read-only) |

- The applicant nav is a centred `--nav-pill` capsule: an inverse pill marks the
  active route. The brand links to the role home, never to `/design`.
- Officer and researcher sidebars group their destinations under visible group
  labels; nothing from another role is rendered, disabled or otherwise.
- Both layouts carry the same right-hand controls: **Language** (every locale in
  `i18n.ts`), **Accessibility** (text size `A / A+ / A++`, theme, control density,
  voice on/off) and the avatar menu.
- The avatar menu contains the **Demo** group (Applicant / Officer / Researcher),
  a **Design system** link to `/design`, and sign out. Demo is the only place a
  role is switched, and `/design` is reachable only from it.
- Choosing a role applies that role’s default theme and density; an explicit
  choice made in the Accessibility panel persists across role changes.
- A 36px `Demo: synthetic data` strip sits directly under the top bar on every
  shell page. It is text-only, one line, and uses `--surface-2` / `--ink-muted`.
- `/` is the public landing when signed out and redirects to the role home when signed
  in. Signed-in pages wait for the first `GET /api/auth/me` (a blank screen fallback, no
  flash of the wrong page), then send a signed-out visitor to `/login` (applicant pages) or
  `/staff` (officer and research pages), and a role that opens another role's route to its
  own home. The API enforces the same rules; the guards only choose the screen.

## Sign-in, register, staff (slice 23)

- **One layout.** `/login`, `/register` and `/staff` share `AuthLayout`: the brand panel
  with a **sample** passport card (public data, labelled "Sample · not issued" where a real
  passport prints its verification code) and live public counts, and the glass card with
  the page's form. The synthetic-data strip closes every card.
- **/login** (applicants): language chips first, then mobile (`+91` prefix, numeric
  keypad, `autocomplete="tel-national"`) and password, the voice greeting switch, and three
  links: create an account, staff sign-in, Try the demo.
- **/register**: step 1 is only the language (large `LanguageTile`s; Continue stays off
  until one is chosen) so everything after it, the welcome wizard included, is already in
  that language. Step 2: name, mobile + Send code, the one-time code, password with its rule
  as a hint. In the demo the code is shown in an `--accent-soft` box with `--ink` text that
  says plainly that no SMS was sent.
- **/staff**: employee ID and password, and a visible **Try demo** switch that swaps the
  form for three persona buttons (the role-tile style, an arrow instead of a radio check).
  Staff pages are English, like the consoles.
- **Errors** are one `role="alert"` line (`.cs-auth__error`: `--reject` border and text on
  `--surface`), the server's own words; a wrong identifier and a wrong password read the same.
- **No account data in the browser.** The session is httpOnly cookies; localStorage keeps
  only `creditsetu-signed-in` = "1" so the prerendered landing knows to skip its signed-out
  first paint. The officer ID is no longer typed anywhere: overrides, notes and case views
  are recorded as the signed-in employee ID, shown read-only in the case pane and Settings.

## Resilience (slice 21)

- **Fail per route, not per app.** Each route renders inside its own error boundary (reset on
  navigation). The shell, the synthetic strip and the navigation stay up around it.
- **One toast, one action.** A failed read shows one toast in the reject colours with the
  request in mono and **Retry**; 4xx answers are states the pages already explain, never
  toasts. It leaves on its own after 12 s.
- **Offline is a banner, not a modal.** Sticky at the top in the refer colours; it pushes the
  page down rather than covering the top bar.
- **Swap the skeleton in place.** Leaving a loading skeleton replaces content in the same
  element (no keyed crossfade): mounting a new view there was scored as a full-viewport layout
  shift (CLS 0.88 on /home before, 0.00 after). Other state changes still crossfade.
- **Switches never disable while saving** (that drops keyboard focus); a change during a save
  is ignored instead.

## The 90-second demo (slice 20)

- **A spotlight, not a modal.** `--tour-scrim` dims everything but the step's element; the
  spotlight moves by `transform` (`--motion-slow`) and resizes instantly. The page stays live
  underneath (the overlay never takes pointer events), so the presenter can still click.
- **Captions are the narrative.** One bar at the bottom: step k/N, a segmented progress track
  (one segment per step, sized by its duration, filled by `scaleX`), the caption at 18px, and
  the controls. Captions never state a probability or promise an approval (demo.test.ts).
- **Notes are for the presenter.** N shows the speaker notes in a panel at the top right (top
  on phones); they never appear in captions.
- **Persona changes happen backstage.** Between personas the tour passes through `/demo` (no
  role guard), so a role-gated page is never rendered under the wrong persona.
- **Offline is said out loud.** The "Offline demo data" badge uses the refer colours and stays
  visible for the whole visit.
- **QR codes are dark on light** in both themes (`--qr-ink` on `--qr-bg`); scanners expect it.

## Research lab (slice 19)

- **Instruments, not pictures.** The reliability scrubber and the drift timeline are SVGs laid
  out in real pixels from their measured width (`useWidth`), so their 12px text stays 12px at
  390. The scrubber's guide, marker and handle move by `transform` (`--motion-base`); the
  timeline's cursor moves by `transform` and quarters ahead of it dim by `opacity`.
- **Replays step on `--motion-step`.** Play on the timeline and "Replay the rule" advance one
  step per `--motion-step` (700ms), stop at the end, and pause while the tab is hidden. Under
  reduced motion each step still advances, but appears instantly.
- **Gaps diverge from the centre.** DP / EOD / CAL bars are one element each, `scaleX` from the
  centre line (negative scales draw left); the frozen tolerance is a shaded zone, and a bar
  past it turns the refer colour.
- **The answer is always on the card.** Worlds show what was expected before the audit ran;
  the replay ends by comparing its verdict with the oracle's.
- **Cards that open stay accessible.** A claim card is not a button: its "Evidence and code"
  button stretches over the card, so the verdict chip keeps its own tooltip.
- **Provenance is part of the page.** Every lab page ends with the run, the generator
  parameters, the seeds and the synthetic label (on `--accent-soft`, never on the aurora).

## Officer console (slice 18)

- **Live means transform and opacity.** Feed rows enter with the fade-rise preset and shift
  with a `layout="position"` tween; histogram and ageing bars are sized by `scaleY` / `scaleX`
  with a `--motion-slow` transition; feature-diff bars slide by `scaleX`. No bar animates
  geometry.
- **New rows glow, then settle.** A row the stream adds slides in (`cs-row-in`,
  `--motion-base`) under an accent wash that fades after 2 s (`cs-row-glow-out`). Under reduced
  motion the wash appears and disappears instantly.
- **Undo is honest.** Bulk and review actions wait 10 s in `DeferredQueue`
  (`src/lib/officer.ts`) before anything is written; the toast counts down and `u` undoes.
  Every action needs a reason template, stored verbatim.
- **Review mode is a room, not a modal.** Full screen on `--bg`, focus trapped, the synthetic
  strip sticky at its top. The backlog ring is 40 segments that light by opacity.
- **The chain is the ledger.** Blocks are rows; the connector is the `prev_hash` link. Verify
  lights each check up the chain from the oldest row on screen, staggered by
  `--motion-stagger / 2` and capped inside `--motion-hero`. A break turns its block red;
  rows after it are dashed (unverified), never hidden.
- **Hashes read as code.** `--font-mono` (system monospace, nothing downloaded) for hashes and
  the served model id.
- **Non-text contrast.** The accent on `--accent-soft`, `--surface` and `--bg`, and the cyan
  of case B on `--surface-2`, are checked at 3:1 in `check-contrast.ts`.

## Applicant pages (slice 17)

- **Every card can be read aloud.** Each applicant card carries a Listen control whose text is
  built from the same locale keys as what is on screen. While speaking, the icon becomes a
  waveform.
- **Decision Theater.** The theater is the one long sequence: four beats share
  `--motion-hero` (a quarter each). It waits until seen, plays once per session, and is a
  still picture afterwards. "Skip" is always offered while it can play.
- **Similarity, not risk.** The people map always says so. Neighbours show the band their
  application fell in and how their inputs differ, never a probability.
- **Gap, not grade.** `/improve` shows the distance to the approval line in points and shades
  where the outcome would be too close to call. Every step "would improve your estimate".
- **Everything is an event.** Consent changes, review requests and staff access all land in
  the tamper-evident ledger and show on the applicant's timeline in plain words.
- **Numbers read like India.** `formatIndian` / `formatRupees` (1,25,000) and dates in the page
  language with Latin digits (`src/lib/format.ts`).

## Fintech language (slice 16)

- **Light, not paint.** Three aurora lights (`--aurora-1/2/3`), drawn as soft radial
  gradients and drifting by transform over `--motion-drift`. They are static under reduced
  motion and paused when the tab is hidden. Every text pair is checked at the light's full
  strength.
- **Glass carries content.** Cards, tiles, KPIs, the sidebar and the top bar use
  `--glass-card` / `--glass-border`. Panels over moving content (login, greeting) add
  `--glass-blur`; app cards do not, because the light is already soft.
- **The Credit Passport is the brand object.** A bank card in `--card-1..3` with `--on-card`
  text, checked at every stop. The decision state is an outlined pill, never a filled one.
  Type scales with the card's own width (container queries).
- **Gradient means primary.** Primary buttons and badges run `--accent` → `--accent-2`.
- **First-run moments.** The splash (≤ `--motion-hero`) and the spoken greeting (dismissible,
  voice optional, real figures only).

## Landing and hero

Night-first: before a role is chosen (`/`, `/login`) the default theme is night.

- **(Superseded in slice 16 by the Credit Passport hero; kept for history.) Setu Constellation.** Every dot is a real sampled synthetic applicant. Size is the loan it
  asked for (area-proportional). Colour is its band token at `--hero-node-alpha`. Lender hubs
  sit on the right; bridge arcs bow upward like the logo's arch and pulse in the decision's
  band colour within `--motion-hero`. The caption always says it is a similarity map, not a
  risk map.
- **Motion.**
  - Drift: `--hero-drift` px over `--motion-drift`.
  - Parallax: at most `--hero-parallax` (12px), with depth. Dots move 1x, links, arcs and
    hubs 0.5x, all as compositor transforms.
  - Pointer glow lifts nearby dots toward full strength.
  - The loop lives in `src/motion/useFrameLoop.ts`. It stops when the tab is hidden or the
    hero is off-screen. Under reduced motion, or without canvas, the same layout renders as a
    static SVG.
- **No text on the field.** The hero measures its text column and the field starts past it,
  with a 120px alpha fade. Below 960px the field is a 260px band above the text.
- **Glass.** The login card is `--glass` with `--glass-blur` backdrop blur. Without
  `backdrop-filter` support it is plain `--surface`. Text on glass is contrast-checked
  composited over `--bg` (`check-contrast.ts`).
- **Role tiles.** A single selection ring glides between tiles (shared layout, transform only).
- **Live strip.** Fixed-size cells, so figures landing never shift the layout. Each figure
  either loads (shimmer bar), shows a value (NumberTicker), or reads "—" (or "No decisions
  yet") with a retry when the summary fails.
- **Sections.** Each section has loading (skeleton), ready and error (retry) states, and
  enters once on scroll (`Stagger inView`). The flow rail draws in with `scaleX` under 400ms.

## Voice and language

For applicants who cannot read or type comfortably, every applicant surface can be heard and
spoken to in the page language.

- **Every visible and spoken string is a locale key.** Home, My result, the gauge (legend,
  "Too close to call", the range caption, "Why a range?"), the applicant nav and the
  synthetic-data strip come from `src/locales/*.json`; the read-aloud text is built from the
  same keys, so the ear hears what the eye sees. Reasons use the API's `reason_key`; feature
  names use `feature.<key>` with the API label as fallback. The honesty wording holds in
  every language: a range, never one number; steps "would improve your estimate", never a
  promise.
- **Read aloud never fails silently.** Device voice first (natural, instant); if the device
  has none for the language, the server voice (eSpeak NG offline, or Bhashini); if neither,
  the card says so in the page language. While the server voice loads the card says
  "Preparing audio…", then "Reading with the CreditSetu voice." The read-along highlight
  follows each sentence on both routes.
- **The mic is always offered.** Browser recognition first; else a short server-transcribed
  recording (Bhashini); else a plain message pointing at the hint buttons. The hint buttons
  are written in each language and parse to their command (`voiceCommands.test.ts`).
- Translations other than English are marked **pending native review** in the locale file
  and in the language picker until a native speaker approves them.

## Acceptance

- `npm run check:contrast` exits 0.
- `npm run lint` exits 0 (no raw colour outside `tokens.css`).
- `npm run test:e2e` screenshots every route at `1440x900`, `1024x768` and
  `390x844` in both themes into `/screenshots`, and axe reports zero serious or
  critical violations.
- Shell tests assert no overlapping top-bar controls and no horizontal overflow
  at `1440`, `1024` and `390` for all three roles.
- `/design` renders every component in both themes.
- `src/` (the backend) is untouched by the design-system work.
