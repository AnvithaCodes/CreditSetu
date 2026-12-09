# Deploying the public demo

The public demo is **one container**: the API serves the static dashboard (`frontend/dist`) and
`/api`. With `DEMO_MODE=1` it is safe to put on the internet:

| Setting | Effect |
|---|---|
| `APP_ENV=demo` | The hosted demo or sandbox. The server refuses to start without a strong `SECRET_KEY` or with `COOKIE_SECURE=0`, as production does, but demo mode is allowed. `APP_ENV=production` (a lender's own data) refuses demo mode and answers 404 for `/docs`, `/redoc` and `/openapi.json`. |
| `SECRET_KEY` | Signs sessions. `render.yaml` has Render generate it once (`generateValue`); it is kept across deploys. |
| `DEMO_MODE=1` | Seeds the 12 demo applicants and the Platform workspace on every start (`deploy/start.sh` → `scripts/seed_demo.py --reset` and `scripts/seed_platform_demo.py --reset`); enables `POST /api/demo/reset` (at most once per `DEMO_RESET_COOLDOWN_S`, default 30 s). |
| `READ_ONLY` (default `1` in demo mode) | Every write to `/api` answers **403**, except the side-effect-free ones: `/api/whatif`, `/api/voice/tts`, `/api/voice/asr`, `/api/demo/reset`, the stateless research routes `/api/platform/observatory/explore`, `/api/platform/feature-space`, `/api/platform/legal/chat/ask`, and the sign-in/session routes. |
| `RATE_LIMIT_PER_MIN` (default `120` in demo mode) | Token bucket per client (first `X-Forwarded-For` hop behind the platform's proxy); **429** with `Retry-After`. |
| `LIVE_SIM=0` | No background writes. |
| `VITE_PUBLIC_DEMO_URL` (build arg) | Where the in-app QR code points (defaults to the page's own origin). |

`GET /api/health` reports `demo: {mode, read_only, rate_limit_per_min}` and
`release: {env, commit}` (the commit comes from Render's `RENDER_GIT_COMMIT`, or `GIT_COMMIT` elsewhere).

With `READ_ONLY=0` the same settings make the **sandbox**: writes are saved until the next start
reseeds the demo. The dashboard says which mode it is in a banner (README, "Hosted demo: two modes").

## Render (blueprint, free plan)

`render.yaml` creates `creditsetu-demo`:
- Docker build;
- the health check on `/api/health` (Render routes traffic to a new deploy only once it answers);
- `APP_ENV=demo`, a generated `SECRET_KEY`;
- `DEMO_MODE=1`, `RATE_LIMIT_PER_MIN=120`, `LIVE_SIM=0`.

**Automatic deploys.** The blueprint pins `branch: main` and `autoDeployTrigger: commit`: every
push to `main`, including a merged pull request, builds and deploys a new version. Pushes to other
branches do not deploy. Render applies these two settings when the blueprint syncs (Blueprints →
the blueprint → **Manual Sync**, or automatically after a push that changes `render.yaml`). If the
service was created by hand rather than from the blueprint, set the same thing in the service's
**Settings → Build & Deploy**: Branch `main`, Auto-Deploy **On Commit**. After each deploy,
`deploy-smoke.yml` checks the live URL (it needs the repository variable `DEMO_URL`).

The checklist below walks through the first deploy.

**The free plan sleeps** after 15 minutes without traffic. The next visitor then waits up to a
minute while it starts. Two things soften that:

- **Keep-alive:** `.github/workflows/keep-alive.yml` pings `/api/health` every 10 minutes once the
  repository variable `DEMO_URL` is set. GitHub runs scheduled workflows from the default branch
  only, and sometimes late, so an occasional sleep can still happen. It also turns scheduled
  workflows off in a public repository after 60 days without activity; re-enable it in the
  Actions tab. One always-on free service uses about 744 of the 750 free instance hours a month,
  so keep only one service awake.
- **In the app:** if `/api/health` has not answered after 2.5 s, the dashboard shows **Waking the
  server (up to a minute)** with a progress bar, **Try again now** and **Use demo data now**. After
  a minute it switches to the bundled demo data by itself (below).

## Any Docker host (Fly.io, Railway, a VM)

```
docker build -t creditsetu --build-arg VITE_PUBLIC_DEMO_URL=https://demo.example.org .
docker run -p 8000:8000 -e APP_ENV=demo -e SECRET_KEY=<48 random characters> -e DEMO_MODE=1   -e GIT_COMMIT=$(git rev-parse HEAD) creditsetu
```

`GIT_COMMIT` lets the smoke check (`--expect-commit`) see which commit is live.

The platform's `PORT` variable is honoured. Put it behind HTTPS (every platform above does).

## Frozen research release and platform data

The image builds the served model and freezes the Platform release at build time
(`outputs/platform_research/model.joblib`, `model_card.json`, `results.json`, plus a SHA-256
`manifest.json`). It also bundles `platform_data/` for the legal corpus, newsroom and
indicators. `deploy/selfcheck.py` runs during the build and again in `deploy/start.sh`; the
container refuses to start if either the release or the corpus is missing, empty or altered.

A normal `python -m src.cli train` in a checkout writes the same release, so local development
and the image serve the same pinned research model.

## Production without DEMO_MODE

Leave `DEMO_MODE=0` and do **not** run the demo seed. Provision the first Platform administrator
with environment variables (all read once at startup):

```
FIRST_ADMIN_EMAIL=admin@example.org
FIRST_ADMIN_PASSWORD=<a strong password>
FIRST_ADMIN_NAME=Platform Administrator
FIRST_ADMIN_EMPLOYEE_ID=ADMIN-1
```

`core.ensure_first_admin()` creates the desktop staff login, its Platform `admin` profile and the
identity link; it is idempotent. Setting only one of the email/password pair, using a weak
password, or naming an existing non-staff account stops the application with a clear error
instead of leaving the deployment without an administrator.

`docker compose` runs with `APP_ENV=production` by default, which also requires a `SECRET_KEY` of at
least 32 characters and refuses `DEMO_MODE=1` (passwordless demo sign-in).

### More staff

Two equivalent ways, both creating the desktop login, the Platform profile with the role and the
identity link **in one transaction** (all or nothing):

* **In the app:** the administrator opens *Admin → Staff* (`POST /api/platform/auth/staff`) and
  adds officers, supervisors and compliance officers.
* **On the server:** `scripts/create_staff.py` (the password comes from `STAFF_PASSWORD` or a
  prompt, never the command line):

  ```
  STAFF_PASSWORD=... python scripts/create_staff.py create --role admin      --employee-id AD-2 --name "Second Admin" --email admin2@lender.example
  STAFF_PASSWORD=... python scripts/create_staff.py create --role supervisor --employee-id SP-1 --name "Ananya Rao"   --email ananya@lender.example
  STAFF_PASSWORD=... python scripts/create_staff.py create --role compliance --employee-id CM-1 --name "Vikram Rao"   --email vikram@lender.example
  STAFF_PASSWORD=... python scripts/create_staff.py create --role officer    --employee-id RM-1 --name "Priya Shah"
  STAFF_PASSWORD=... python scripts/create_staff.py create --role researcher --employee-id RS-1 --name "Meera Nair"
  ```

  `--email` is required for admin, supervisor and compliance. Researchers get no Platform profile.

`scripts/bind_unified_demo.py` is a **demo-only** repair tool. It re-links the seeded demo accounts by
employee id and e-mail, fails with exit 1 if the seeds are missing or a link conflicts, and reads
`DEMO_STAFF_PASSWORD` from the environment when it has to recreate a governance login.

## Static frontend + API on separate hosts

The dashboard calls relative `/api/...` URLs, so a static host only needs a rewrite to the API:

```
# Netlify  (frontend/public/_redirects)
/api/*  https://creditsetu-demo.onrender.com/api/:splat  200
/*      /index.html                                         200
```

Build with `npm run build` and publish `frontend/dist`. Server-Sent Events pass through
rewrites on Netlify and Vercel. If the API is down, the static site still serves
`/demo/fixtures.json`, and the dashboard runs the demo from it.

## Offline demo data (resilient mode)

`scripts/record_demo_fixtures.py` seeds a temporary database and calls every endpoint the
90-second demo reads, through the real app and the served model. It writes
`frontend/public/demo/fixtures.json` (about 400 KB, not part of the JS bundle).

The dashboard switches `/api/*` to that recording in four cases:
- `/api/health` has not answered after a minute of "Waking the server";
- the visitor pressed **Use demo data now**;
- there is no API behind the host at all (a 404, or a static host answering with its own page);
- `?offline=1` is in the URL.

It then shows a **Demo data** badge and refuses every write. Re-record after retraining the model.

## The QR code

* In the app: avatar menu → **Demo → Open on your phone**.
* For slides: `cd frontend && node scripts/make-demo-qr.mjs https://<url>` writes `docs/demo-qr.svg`.

Both open `<url>/?tour=1`, which starts the 90-second demo.

## Checklist

### Environment variables (Render → the service → Environment)

| Variable | Value | Set by |
|---|---|---|
| `APP_ENV` | `demo` | `render.yaml` |
| `SECRET_KEY` | 256 random bits | Render (`generateValue`), once |
| `DEMO_MODE` | `1` | `render.yaml` |
| `READ_ONLY` | unset (read-only); `0` only for a sandbox | you, for a sandbox |
| `RATE_LIMIT_PER_MIN` | `120` | `render.yaml` |
| `LIVE_SIM` | `0` | `render.yaml` |
| `VITE_PUBLIC_DEMO_URL` | the service URL, for the QR code | you, after the first deploy |
| `SECURITY_CONTACT` | an `https:` or `mailto:` address for vulnerability reports; unset, `/.well-known/security.txt` is not served | you |
| `OTP_PROVIDER`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | only to send real sign-up codes (needs `READ_ONLY=0`) | you |

GitHub (Settings → Secrets and variables → Actions → **Variables**): `DEMO_URL` = the service URL,
for example `https://creditsetu-demo.onrender.com`. The keep-alive ping and the post-deploy smoke
check read it. Without it, both skip with a notice.

### First deploy

1. Render → **New → Blueprint** → pick this repository. Render creates the service and the
   generated `SECRET_KEY` from `render.yaml`, then asks for the variables marked `sync: false`.
   Fill in `SECURITY_CONTACT` and leave the rest empty for now.
2. Wait for the first deploy to go live. The Docker build trains the served model and freezes the
   research release; expect 5-15 minutes on the free plan.
3. Set `VITE_PUBLIC_DEMO_URL` to the service URL, and redeploy so the QR code points at it.
4. Set the GitHub variable `DEMO_URL` to the same URL.
5. Actions → **deploy-smoke** → **Run workflow**. Every check should pass: health, page, headers,
   cross-site write refused, Try demo sign-in, 34/34 claims, read-only writes refused.
6. Open the URL. The banner should read "Public demo, read-only by design".
7. Actions → **keep-alive** should show a green run within 10 minutes.

### Every deploy

Render deploys `main` on each push. The **deploy-smoke** workflow on that push waits until the
live `/api/health` reports the pushed commit (up to 30 minutes). It then runs
`scripts/smoke_check.py` against the live URL and fails on any error; the job summary lists every
check. A red run means the live demo is broken or never got the new commit. Look at the
service's deploy log in Render first.

If a deploy fails, the first line of the container log says why. `configcheck: FAIL: APP_ENV=demo
needs SECRET_KEY of at least 32 characters` means the service has a short `SECRET_KEY` of its own
(the blueprint never overwrites one): delete it and run **Manual Sync** so Render generates one, or
set a value of 32 characters or more. `refuses COOKIE_SECURE=0` means removing that variable.
Render keeps the previous version live until a new one passes the health check.

### Rollback

1. Render → the service → **Events**: find the last deploy whose smoke check was green, and choose
   **Rollback** on it. Render redeploys that earlier build.
2. Check whether Render paused automatic deploys after the rollback (the service's Settings). Turn
   them back on once `main` is fixed, or the next push will not deploy.
3. Fix forward on `main`, preferably by `git revert <bad commit>` and a push. Never force-push
   `main`. The push deploys, and deploy-smoke checks it.
4. Actions → **deploy-smoke** → **Run workflow** to confirm what is live now.

### Demo day

The day before:
1. Do not merge to `main` from now until after the demo, so nothing deploys mid-talk. Pausing
   automatic deploys in Render works too.
2. Actions → **deploy-smoke** → **Run workflow**: all green. The job summary shows the live commit.
3. Actions → **keep-alive**: recent runs green, and the workflow is not disabled.
4. Scan the QR code on a phone and run the 90-second demo once (`<url>/?tour=1`).
5. Have a fallback ready: `<url>/?offline=1` runs the same demo from the bundled recording with no
   server at all. A laptop with `docker run -p 8000:8000 -e APP_ENV=demo -e SECRET_KEY=... -e DEMO_MODE=1 creditsetu`
   is the next step down.

30 minutes before:
1. Open the URL to wake it. If "Waking the server" shows, wait for it; the keep-alive should have
   prevented this.
2. To start from clean demo data, restart the service in Render; every start reseeds.
3. Check the banner ("Public demo, read-only by design") and that the badge does **not** say
   "Demo data". If it does, the server was not reached: use `?offline=1` deliberately, or the
   local copy.

## What is not done for you

Creating the hosting account, pressing deploy, and setting `DEMO_URL`, `SECURITY_CONTACT` and
`VITE_PUBLIC_DEMO_URL`: that needs your accounts. Everything else (image, seed, read-only mode,
rate limit, health check, generated key, keep-alive, smoke check, QR) is in the repository.
