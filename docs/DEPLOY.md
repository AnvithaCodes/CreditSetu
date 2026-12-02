# Deploying the public demo

The public demo is **one container**: the API serves the static dashboard (`frontend/dist`) and
`/api`. With `DEMO_MODE=1` it is safe to put on the internet:

| Setting | Effect |
|---|---|
| `DEMO_MODE=1` | Seeds the 12 demo applicants and the Platform workspace on every start (`deploy/start.sh` → `scripts/seed_demo.py --reset` and `scripts/seed_platform_demo.py --reset`); enables `POST /api/demo/reset` (at most once per `DEMO_RESET_COOLDOWN_S`, default 30 s). |
| `READ_ONLY` (default `1` in demo mode) | Every write to `/api` answers **403**, except the side-effect-free ones: `/api/whatif`, `/api/voice/tts`, `/api/voice/asr`, `/api/demo/reset`, the stateless research routes `/api/platform/observatory/explore`, `/api/platform/feature-space`, `/api/platform/legal/chat/ask`, and the sign-in/session routes. |
| `RATE_LIMIT_PER_MIN` (default `120` in demo mode) | Token bucket per client (first `X-Forwarded-For` hop behind the platform's proxy); **429** with `Retry-After`. |
| `LIVE_SIM=0` | No background writes. |
| `VITE_PUBLIC_DEMO_URL` (build arg) | Where the in-app QR code points (defaults to the page's own origin). |

`GET /api/health` reports `demo: {mode, read_only, rate_limit_per_min}`.

## Render (blueprint, free plan)

1. Push the repository to GitHub.
2. Render dashboard → **New → Blueprint** → pick the repo. `render.yaml` creates `creditsetu-demo`
   (Docker, health check `/api/health`, `DEMO_MODE=1`, `RATE_LIMIT_PER_MIN=120`, `LIVE_SIM=0`).
3. After the first deploy, set `VITE_PUBLIC_DEMO_URL` to the service URL
   (e.g. `https://creditsetu-demo.onrender.com`) and redeploy, so the QR code points at it.
4. Check: `curl https://<url>/api/health` shows `"demo": {"mode": true, "read_only": true, ...}`.

The free plan sleeps when idle; the first request after a sleep takes ~30 s. If the API does
not answer within 3 s, the dashboard switches to **Offline demo data** (below), so the demo
still runs.

## Any Docker host (Fly.io, Railway, a VM)

```
docker build -t creditsetu --build-arg VITE_PUBLIC_DEMO_URL=https://demo.example.org .
docker run -p 8000:8000 -e DEMO_MODE=1 creditsetu
```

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

`scripts/record_demo_fixtures.py` seeds a temporary database, calls every endpoint the
90-second demo reads through the real app and the served model, and writes
`frontend/public/demo/fixtures.json` (~400 KB, not part of the JS bundle). When `/api/health`
fails (or `?offline=1`), the dashboard answers `/api/*` from that file, shows an
**Offline demo data** badge, and refuses every write. Re-record after retraining the model.

## The QR code

* In the app: avatar menu → **Demo → Open on your phone**.
* For slides: `cd frontend && node scripts/make-demo-qr.mjs https://<url>` writes `docs/demo-qr.svg`.

Both open `<url>/?tour=1`, which starts the 90-second demo.

## What is not done for you

Creating the hosting account and pressing deploy: that needs your credentials. Everything
else (image, seed, read-only mode, rate limit, health check, QR) is in the repository.
