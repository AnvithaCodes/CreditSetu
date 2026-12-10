# CreditSetu Android build report

The APK now holds **the whole app, every role**: applicant, loan officer, researcher and the
Platform / Enterprise workspace (governance admin included). It is built and ready to install:

**`C:\email\el5\CreditSetu-main\frontend\android\app\build\outputs\apk\debug\app-debug.apk`** (10.0 MB, under the 15 MB limit)

It is a research prototype: sideload it, never publish it to Google Play.

## Install on a phone

1. Copy the APK to the phone.
2. Allow "Install unknown apps" when Android asks.
3. Open **CreditSetu**, tap **Try demo** and pick a user:

| Demo user | Role | Opens on |
|---|---|---|
| Asha | Applicant | Home |
| Rohan Iyer | Loan officer | Officer overview |
| Dr. Meera Nair | Researcher | Model |
| Admin (AD-100) | Platform governance admin | Officer overview, plus the admin tables |

[ANDROID.md](ANDROID.md) has the full sideloading steps.

## How it was tested

There is no emulator system image on the build machine, so the APK was **not run on a phone or
emulator**. Instead, the app's own build (`VITE_NATIVE=1`) was run in a phone-sized Chromium
window (390 × 844, plus 360 and 412 px for the top bar):

- **Against a local copy of the backend, in token mode.** All four demo users, every page in their
  menus: Asha 19/19, Rohan 18/18, Dr. Meera 9/9, AD-100 11/11. No API errors, no console errors,
  every API call carried `Authorization: Bearer`, and no cookie was ever sent. The Platform
  workflow socket connected with the token as its subprotocol.
- **On the bundled demo data only (no server).** The same 57 pages all load from the fixtures,
  each user seeing their own data.
- **On every user:**
  - The menu drawer fills the screen, edge to edge.
  - Back (Escape) closes it.
  - The top bar's five controls fit at 360 and 412 px without overlapping.
  - Day / night switches from **Accessibility**, and the status-bar colour follows it.
  - No page scrolls sideways.
  - The "Demo data" badge sits in the top strip and the drawer covers it.

## What changed

- **All roles in the app.** `src/appRoutes.tsx` is the one route table for the website and the app.
  Every page is a lazy chunk: the officer, research and workspace pages load only when opened.
- **Staff sign-in by token.** This covers the officer, researcher and Platform staff demo users,
  and staff accounts with an employee id and password. Every API path sends the bearer token:
  - the Platform workspace;
  - the research client;
  - the ledger export;
  - evidence uploads and downloads.
- **Live updates.** Polling replaces server-sent events in the app. The workflow socket sends the
  token as the `bearer` subprotocol, never in the URL.
- **Exports and attachments.** The ledger JSONL, admin CSV, table CSVs, observatory runs and
  evidence files are saved through the Android share sheet (`@capacitor/filesystem` +
  `@capacitor/share`). The WebView cannot download a blob.
- **Offline demo for every role.** The fixtures now hold each demo user's own answers, and the
  workflow page says "Demo data · no live updates".
- **Phone layout.**
  - The drawer runs full-bleed under the status and gesture bars.
  - The demo-data badge docks in the strip and never covers content.
  - Pages leave room above the floating button.
  - Wide tables scroll inside their own box.
  - The sign-in pages respect the gesture bar.
  - The workflow canvas controls moved away from the floating button.
- **Hardware Back** closes the top dialog, drawer or popover before navigating.
- **Security.** `@capacitor/android`, `core` and `cli` are now 6.2.4, which fixes the critical
  advisory GHSA-rvm3-566m-v7fv; the dependency gate passes. `framer-motion` is pinned to 11.18.2.

## Checks on the APK

- Package `in.creditsetu.app`, Android 5.1 and up (minSdk 22, targetSdk 34).
- Permissions: Internet, microphone (asked only on first use) and network status. Exports need no
  storage permission: they are written to the app's cache and shared from there.
- 8 Capacitor plugins, including `@capacitor/filesystem` 6.0.3 (new).
- No Plotly. The staff pages are separate lazy chunks, and the entry chunk is 433 KB (CI limit 600 KB).
- The signature verifies with the debug key (v1 and v2 schemes).

## Results

| Check | Result |
|---|---|
| Backend: pytest | 646 pass, 10 skipped (656) |
| Frontend unit: Vitest | 408 pass (new: Back-button overlay closing, demo-data badge) |
| End-to-end: Playwright | 199 of 200 pass (see below) |
| Android phone e2e (`native-mobile` project, Pixel 7) | 4 pass |
| Type check (`tsc -b`), colour lint, contrast (246 checks) | pass |
| Web build and bundle budgets | pass |
| Dependency gate (`security_gate.py`, npm) | pass, no known vulnerabilities |
| `build:native`, `cap sync android`, `gradlew assembleDebug`, `apksigner verify` | pass |

The one e2e failure, *the gauge travels from /home to /result as a shared element*
(`tests/e2e/motion.spec.ts`), is a frame-timing test of the web app's page transition. It fails
the same way on the untouched project snapshot (`CreditSetu-mainUpdate09.zip`) on this machine, so
it was failing before these changes; it is not related to the Android work. Two other e2e tests
were updated because the demo-data badge can now be docked: they look for the visible badge.

TESTS.md and the README test badge were regenerated with `scripts/gen_tests_md.py`.

## CI and docs

- **`ci.yml`, frontend job:** the Playwright run now includes the `native-mobile` project. It
  builds the app bundle and drives the officer and the researcher on a phone screen in token mode.
- **`ci.yml`, android job:** fails if any of these is true:
  - Plotly is in the app bundle;
  - a staff page is not its own lazy chunk;
  - the entry chunk is over 600 KB;
  - the APK is over 15 MB.
- **`android-release.yml`:** the release notes and comments now describe the all-roles app.
- **`docs/ANDROID.md`:** rewritten for all roles. It covers:
  - what is in the app, and the demo users;
  - token sign-in for staff, and the WebSocket subprotocol;
  - exports through the share sheet;
  - the offline demo for each role;
  - the new e2e project.
- **`capacitor.config.ts`:** the header comment now describes the all-roles app.

## Specific to the build machine

- The build used the Java runtime bundled with Android Studio (Java 21), because downloading
  JDK 17 was blocked. CI uses Java 17.
- The network inspects HTTPS traffic. Gradle and npm need the network's root certificate, as
  described in ANDROID.md.
