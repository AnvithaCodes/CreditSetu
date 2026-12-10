# CreditSetu for Android

CreditSetu ships an installable Android app for the **Applicant** role, built for demos on a phone.
Loan officers, researchers and the platform workspace stay on the web.

> **Research prototype.** The app is not published to Google Play and never will be. CreditSetu is
> not a lender, and all applicant data in the demo is synthetic. Install the app by sideloading it
> (see below).

| | |
|---|---|
| App id | `in.creditsetu.app` |
| Wrapper | Capacitor 6 (`frontend/capacitor.config.ts`, `frontend/android/`) |
| Web bundle | `npm run build:native` → `frontend/dist-native/` (about 5 MB) |
| APK size | debug ≈ 10 MB, release ≈ 8 MB (CI fails above 15 MB) |
| Android | 5.1+ (minSdk 22), targetSdk 34 |
| Backend | `VITE_API_BASE_URL` in `frontend/.env.native` (default `https://creditsetu-demo.onrender.com`) |

## What is in the app

The native build is selected with `VITE_NATIVE=1` (`vite build --mode native` loads `.env.native`).
It swaps `src/App.tsx` for `src/AppNative.tsx`, which contains only the applicant routes:

`/login`, `/register`, `/home`, `/result`, `/improve`, `/consent`, `/help`, `/tracking`,
`/copilot`, `/passport`, `/verify`.

Desktop-only chunks are not in the APK at all. That includes Plotly, the observatory, the officer
and research pages, and the platform workspace. `/staff` shows a note that staff sign in on the
website. CI fails if any of these chunks appear in the native bundle.

Native pieces:

| Feature | How |
|---|---|
| Sign-in | Token mode (see below); tokens are kept in the Android Keystore through `@aparajita/capacitor-secure-storage` |
| "Try the demo (Asha)" | One tap on the sign-in screen signs in the demo applicant |
| Voice commands, Copilot hold-to-talk | `@capacitor-community/speech-recognition` (the WebView has no Web Speech recognition); see `src/lib/nativeSpeech.ts` |
| Read aloud | `@capacitor-community/text-to-speech` |
| Share the Credit Passport | Android share sheet (`@capacitor/share`) |
| Hardware Back | Closes an open dialog first, then goes back; on Home or Sign-in it exits the app (`src/native/NativeBridge.tsx`) |
| Notches / gesture bar | Safe-area insets (`src/native/native.css`, `viewport-fit=cover`) |
| Offline | `@capacitor/network` drives the offline banner. When the server can't be reached, the app answers from the bundled demo fixtures (`public/demo/fixtures.json`), read-only. |
| Splash / icon | Generated from the arch logo (`frontend/assets/`, `npx capacitor-assets generate --android`) |

### Permissions

Only these permissions are requested:

- `INTERNET`
- `RECORD_AUDIO`: asked for the first time someone taps a microphone button, not at install.
- `ACCESS_NETWORK_STATE`: a normal install-time permission, used by `@capacitor/network` for the offline banner.

Cleartext HTTP is blocked in three places:

- `res/xml/network_security_config.xml`: `cleartextTrafficPermitted="false"`, system CAs only.
- `usesCleartextTraffic="false"`.
- The Capacitor `cleartext: false` setting.

App data is excluded from backups (`allowBackup="false"`, `data_extraction_rules.xml`).

### Auth: token mode

The web app uses HttpOnly cookies. A WebView at `https://localhost` can't rely on third-party
cookies, so the app uses bearer tokens instead:

1. `POST /api/auth/token` returns a pair of tokens:
   - `{"grant_type":"password",...}` signs in with a password.
   - `{"grant_type":"demo","persona":"asha"}` signs in to the demo (demo mode only).
   - `{"grant_type":"refresh_token",...}` renews a session.
2. The access token is short-lived (15 min, `ACCESS_TOKEN_TTL_S`) and the refresh token lasts
   7 days (`REFRESH_TOKEN_TTL_S`). Both are stored in the Android Keystore.
3. Each request sends `Authorization: Bearer <access>`. The token is refreshed before it expires,
   and once more after a 401. `POST /api/auth/token/revoke` signs out.

The backend accepts **either** the cookie **or** the bearer token on every route. The
`tests/test_token_auth.py` tests cover both methods, token rotation and revocation, and IDOR
checks: a bearer token for one applicant can't read another applicant's data.

The app's origin is `https://localhost` (`androidScheme: "https"`). It must be listed in the
backend's `CORS_ORIGINS`. It already is in `render.yaml` and `.env.example`.

## Build locally

Prerequisites:

- Node 22.
- JDK 17. Android Studio's bundled JBR also works: `C:\Program Files\Android\Android Studio\jbr`.
- The Android SDK, platform 34 and build-tools.

```bash
cd frontend
npm ci
npm run build:native          # tsc + vite build --mode native -> dist-native/
npx cap sync android          # copies dist-native into the Android project + plugins
cd android
./gradlew assembleDebug       # Windows: gradlew.bat assembleDebug
# -> android/app/build/outputs/apk/debug/app-debug.apk
```

Notes:

- **SDK location.** Gradle needs `frontend/android/local.properties` (gitignored) containing
  `sdk.dir=C:/Users/<you>/AppData/Local/Android/Sdk`. Use forward slashes on Windows; backslashes
  give "The filename, directory name, or volume label syntax is incorrect". Android Studio writes
  this file for you when you open `frontend/android`.
- **Another backend.** Edit `VITE_API_BASE_URL` in `frontend/.env.native`, or set it in the
  environment, before running `build:native`. It must be HTTPS, and that backend's `CORS_ORIGINS`
  must include `https://localhost`.
- **Corporate TLS inspection** (Zscaler, Cato, etc.). If Gradle fails with `PKIX path building
  failed`, the proxy's root certificate is missing from Java's trust store. Copy the JDK's
  `lib/security/cacerts`, import the proxy root with
  `keytool -importcert -keystore <copy> -alias proxy -file root.cer`, then point both
  `GRADLE_OPTS` and `JAVA_TOOL_OPTIONS` at it:
  `-Djavax.net.ssl.trustStore=<copy> -Djavax.net.ssl.trustStorePassword=changeit`.
- **Debug in Chrome.** WebView debugging is off (`webContentsDebuggingEnabled: false`). To inspect
  the app at `chrome://inspect`, set it to `true` temporarily.

Check the APK:

```bash
$ANDROID_HOME/build-tools/<ver>/apksigner verify --print-certs app-debug.apk
$ANDROID_HOME/build-tools/<ver>/aapt2 dump permissions app-debug.apk
```

## Install on a phone (sideload)

1. Copy the APK to the phone, or download it from the GitHub Release by scanning its QR code.
2. Open it. Android asks to allow installs from that source (Files, Chrome, …). Allow it once:
   **Settings → Apps → Special app access → Install unknown apps**.
3. Or, with USB debugging on, run `adb install -r app-debug.apk`.
4. Open **CreditSetu**, then tap **Try the demo (Asha)**.

Play Protect may warn that the app is from an unknown developer. That is expected for a sideloaded
research build: choose **Install anyway**.

## Demo without the server

The app needs no network to demo. At start-up it checks `GET /api/health`:

- **Server answers:** live data.
- **Server is asleep:** a free Render instance can take up to a minute to wake. The app shows a
  "waking up" screen with a **Use demo data now** button, and switches to the bundled fixtures by
  itself after 60 s.
- **Phone is offline:** the bundled fixtures are used at once.

On demo data, a **Demo data · recorded <date>** badge shows on every screen and changes are not
saved. Only **Try the demo** sign-in works offline. To refresh the fixtures, run
`python scripts/record_demo_fixtures.py`.

## CI

The `android` job in `.github/workflows/ci.yml` runs on every push and pull request. It uses
Java 17 and Node 22, and runs these steps in order:

1. `npm ci`
2. `npm run build:native`, with `VITE_NATIVE=1`
3. A check that the native bundle contains no desktop-only chunks
4. `npx cap sync android`
5. `./gradlew assembleDebug`
6. A check that the APK is under 15 MB
7. Upload the APK as the `creditsetu-debug-apk` artifact

### Signed releases

`.github/workflows/android-release.yml` runs when you push a tag `android-v*`, or by hand with a
tag name. It:

1. builds the native bundle;
2. decodes the keystore from secrets into a temp file;
3. runs `./gradlew assembleRelease`;
4. runs `apksigner verify`;
5. generates a QR code PNG of the download link;
6. creates a GitHub Release with the APK and the QR code attached;
7. deletes the temp keystore.

The workflow needs four repository secrets. **The keystore is never committed**: `*.jks`,
`*.keystore`, `*.p12` and `keystore.properties` are gitignored.

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | `base64 -w0 creditsetu-release.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | keystore password |
| `ANDROID_KEY_ALIAS` | key alias |
| `ANDROID_KEY_PASSWORD` | key password |

Create a keystore once, keep it outside the repository, and back it up. A different key can't
update an installed app.

```bash
keytool -genkeypair -keystore creditsetu-release.jks -alias creditsetu \
  -keyalg RSA -keysize 2048 -validity 10000
```

Gradle reads the signing settings only from the environment:

- `CREDITSETU_KEYSTORE_PATH`
- `CREDITSETU_KEYSTORE_PASSWORD`
- `CREDITSETU_KEY_ALIAS`
- `CREDITSETU_KEY_PASSWORD`
- `CREDITSETU_VERSION_NAME`
- `CREDITSETU_VERSION_CODE`

To build a signed release locally, set those variables and run `./gradlew assembleRelease`.

The release is a GitHub Release only. **Do not upload it to Google Play.**
