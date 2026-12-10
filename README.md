# CreditSetu

**An end-to-end alternative-credit decision-support pipeline that combines calibrated risk estimation, explainability, constrained actionable recourse, and proxy-bias auditing for a data-scarce, India-focused lending scenario.**

RVCE · V Semester Experiential Learning · SDG 9.3 · Mentor: Prof. Saraswathi Govind Datar

[![Live demo smoke check](https://github.com/AnvithaCodes/CreditSetu/actions/workflows/deploy-smoke.yml/badge.svg?branch=main)](https://github.com/AnvithaCodes/CreditSetu/actions/workflows/deploy-smoke.yml) [![Security checks](https://github.com/AnvithaCodes/CreditSetu/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/AnvithaCodes/CreditSetu/actions/workflows/security.yml)

<!-- tests:start -->
[![CI](https://github.com/AnvithaCodes/CreditSetu/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AnvithaCodes/CreditSetu/actions/workflows/ci.yml?query=branch%3Amain) [![Tests: 1,402](https://img.shields.io/badge/tests-1402-informational)](TESTS.md)

**1,402 automated tests**, all run in CI on every push: 657 backend (pytest), 412 frontend unit (Vitest), 200 end-to-end and 132 visual (Playwright), plus 1 quarantined as flaky (run, but not blocking: [QUARANTINE.md](frontend/tests/e2e/QUARANTINE.md)). Every other test must pass. Generated from the test reports into [TESTS.md](TESTS.md); CI fails if this line is stale.
<!-- tests:end -->

> **Research prototype on synthetic data.** CreditSetu is not a validated credit-scoring system. All results come from a literature-grounded synthetic generator and show how the _pipeline_ behaves under stated assumptions. They say nothing about real borrowers. See [What this does not show](#what-this-does-not-show).

---

## What it does

Micro and informal businesses with no bureau history can't be scored by traditional credit models. CreditSetu scores them from behavioural signals (recharge regularity, transaction frequency and stability, inventory turnover, digital engagement) and attaches four things to every decision:

| Pillar               | What you get                                                                              | Where                                            |
| -------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **Calibrated risk**  | P(repay within 180 days, no 90+ DPD), calibrated time-aware so that "78%" means 78%       | `src/model.py`, `src/calibrate.py`               |
| **Explanation**      | Exact TreeSHAP of the _same_ model that scored, plus a top-k stability score              | `src/explain.py`                                 |
| **Recourse**         | ≤ 3 realistic changes that would flip a refer/decline to approve, independently validated | `src/recourse_engine.py`, `src/recourse_cost.py` |
| **Proxy-bias audit** | Offline DP / EOD / group-calibration audit, itself tested against a 4-scenario oracle     | `src/fairness_audit.py`                          |

Two dashboard views sit on top: a **loan officer workspace** (score, explanation, recourse, append-only audit trail) and an **applicant view** (plain-language reasons and a what-if simulator). There are also research and fairness pages showing every experiment.

## Quick start

Requires **Python 3.13** and **Node 22**: the same versions CI and the Dockerfile use (`.python-version` is the source; `tests/test_versions_aligned.py` fails if they drift).

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate     macOS/Linux: source .venv/bin/activate
pip install -r requirements-dev.txt

python -m src.cli train               # served model bundle (~15 s)
python -m src.cli reproduce --quick   # experiments + figures + summary + claims check, smoke version (~6 min)
# python -m src.cli reproduce         # full protocol, the numbers in the report (~45 min)
python -m src.cli validate            # re-check every published claim against the results

cd frontend && npm install && npm run build && cd ..
python -m src.cli serve               # http://127.0.0.1:8000  (API docs at /docs)
python -m pytest                      # current counts: TESTS.md
```

Frontend development with hot reload: run `uvicorn src.api.main:app --reload` and `cd frontend && npm run dev`, then open http://localhost:5173 (`/api` is proxied; set `API_PROXY=http://127.0.0.1:<port>` if the API runs elsewhere).

End-to-end tests run against the **production build** (`npm run build && vite preview` on port 4173, started by `playwright.config.ts`), not the dev server: on-demand dev transforms made parallel page loads slow enough to time out, and the build is what users get. `tests/e2e/motion.spec.ts` checks `?motion=off` (nothing animates at all), the persisted Reduce motion switch, the shared gauge hop from `/home` to `/result` (seen mid-flight, position only), `/design/motion`, the live-queue fallback to polling, that the FPS overlay never ships, and a trace test that fails on any long task over 200ms during the hero animation. Element screenshots use a stable-size clip (`expectElementShot`), because element boxes at fractional positions rounded to different heights between runs. Specs that take element screenshots load pages with `?motion=off` so every animation is instant and snapshots are deterministic; specs that measure geometry or run axe with motion on first wait for `motionSettled()` (`tests/e2e/motion-helpers.ts`).

**Which run backs the research pages.** `/api/research/results`, `/api/research/claims` and `/api/audit/latest` all return `source: "full" | "quick"` (and an `X-Research-Source` header). `outputs/results.json` from `reproduce` is `full` and always wins; `outputs/results_quick.json` from `reproduce --quick` is `quick`, and the dashboard then shows a **Quick run, under-powered** chip on the transparency centre and the officer fairness watch.

**Constellation (similarity map, not a risk map).** `python -m src.train` fits a 2-D PCA of the 7 standardised model features on the training data (`src/constellation.py`, numpy only) and stores the projection plus a seeded 600-point sample of training applicants in the bundle; `outputs/model_card.json` carries the projection metadata only. `GET /api/constellation` returns those points (`x`, `y`, calibrated `p`, `band`, and an `id` that is an HMAC of the row position under a secret key kept in the bundle, so ids cannot be mapped back to training rows; neighbour deltas do reveal a sampled row's synthetic inputs). `POST /api/score`, `POST /api/whatif` and `POST /api/applicants/{id}/rescore` add the applicant's `position` `[x, y]` and its 5 nearest `neighbours` (Euclidean distance in the full standardised 7-D space, with raw-unit feature deltas). Nearby points had similar *inputs*; the axes have no risk meaning and distance is not a score. Position and neighbours are computed live and not written to the audit log, so stored history returns them as `null`; a bundle trained before this slice serves `null` and `/api/constellation` answers 503 until it is retrained.

**Live decision stream and simulator.** `GET /api/stream/decisions` is a Server-Sent Events feed (`text/event-stream`): one `summary` from the database on connect, then a `decision` for every committed score (`POST /api/score`, `/rescore`, the simulator), an `override` for every officer override, a fresh `summary` after each, and a `: ping` comment every 15 s when idle. Frames are `id: <n>\nevent: <name>\ndata: <compact json>\n\n`; a stream opens with `retry: 3000` and ends by itself after 300 s (browsers reconnect automatically and receive a fresh `summary`), so a server shutdown never waits on an open tab; payload schemas are `DecisionEvent`, `OverrideEvent` and `SummaryEvent` in `/docs`. The bus (`src/live.py`) is in-process, so with several API workers each streams only its own decisions. For demo traffic, start the server with `LIVE_SIM=1` and `POST /api/sim/start` (`{"interval_s": 2.0, "seed": 7, "max_events": null}`): one background task draws seeded synthetic applicants (`generate(seed=seed + batch_no, n=200)`, rows in order, so a seed fixes the whole sequence) and runs each through the real scoring path, with references `SIM-<seed>-<k>`. `POST /api/sim/stop` stops it, `GET /api/sim/status` reports it; without `LIVE_SIM=1` start/stop answer 403.

**Tamper-evident ledger.** `score_logs` and `audit_events` are hash chains (`src/ledger.py`): every row stores `prev_hash` (the previous row's hash; 64 zeros for the first) and `row_hash` = SHA-256 over the table name, `prev_hash` and every other column, set by an ORM `before_insert` listener on every insert path. `GET /api/ledger/verify` re-hashes each chain in id order (short paged reads) and returns `ok: true` with each chain's row count and head hash, or `ok: false` with `first_broken` = `{table, index, id, reason}`; a corrupted cell is a reported break, never a 500. Detected from the database alone: an edit to any column of any row but the newest (`tests/test_ledger.py` edits every hashed column directly in SQLite), deleting or reordering rows before the newest, and NULLing hashes after the first hashed row. **Not** detected from the database alone: deleting, editing or re-hashing the newest row, or appending forged rows; record a head hash outside the database and pass it back as `?anchor=<hash>`, and `ok` then also requires that row to still be in an intact chain. Row ids are not covered, and anyone who rewrites every later hash is not caught: this is a hash chain, not a signature. Legacy rows from before the columns existed are chained by `scripts/backfill_ledger.py` (also run by `init_db`), which only ever fills the leading unhashed run, so it can never re-chain a gap someone made. Writers serialise in-process with a lock and across processes with an early SQLite write lock or a PostgreSQL advisory lock.

**Passport verification.** `GET /api/verify/{code}` matches a Credit Passport verification code (SHA-256 of the canonical recorded decision) to its row and returns only the band, its 95% range, the model version, when it was recorded (to the minute) and the synthetic flag: no applicant id, reference, name, features, reasons or exact probability. The matched row is re-hashed on every request, so a decision altered after the passport was printed no longer verifies (404). The applicant home and passport read `GET /api/me/applicant` / `GET /api/me/passport`: the newest application of the **signed-in applicant account** (see *Accounts and sessions*). There is no hard-coded `DEMO-DASH` lookup and no fallback to another applicant; an account with no application yet is sent to the welcome wizard, which starts one.

**Consent in the ledger.** `POST /api/applicants/{id}/consent` takes the full consent state (`decision`, `human_review`, `research`; strict booleans) and writes one append-only event to `consent_events`, a third hash chain covered by `GET /api/ledger/verify`. Only the signed-in applicant who owns the application may record it (401 signed out, 403 for staff, 404 for anyone else's application); the actor is always `applicant:<public id>` from the session, and there is no client-supplied actor. Events are never edited: withdrawing is a newer event, and the newest is the current consent (listed as `consents` on `GET /api/applicants/{id}` and `/api/me/applicant`, and as kind `consent` in the audit feed). While consent for decisions is withdrawn, `POST /rescore` answers 409. The passport reports the consent **in force when its decision was made**: `consent_at` is the start of the unbroken run of grants covering `scored_at` (a later research-only toggle does not move it), `decided_without_consent` flags a decision recorded while consent was withdrawn, and `consent_withdrawn` reports the newest event. The applicant home's consent switches record each change this way and say whether it was recorded. All API timestamps carry an explicit UTC offset.

**Simulated rows are operational data only.** They live only in the operational database (the same `applicants` / `score_logs` tables as live traffic), are tagged `source='simulation'` (live rows are `'live'`; `NULL` is a legacy row from before provenance was recorded, which was live), and never feed experiments or research claims: those are computed solely from `outputs/results.json` by the offline protocol, which never reads the database. `tests/test_live.py` checks that `/api/research/results` and `/api/research/claims` are byte-identical before and after a simulator run. `GET /api/portfolio/summary?include_simulation=false` excludes simulated applicants and rows from every aggregate (`simulation_scores` says how many were included otherwise). `source` is not part of the passport verification code, so codes issued before the column existed are unchanged.

**Schema evolution.** There is no migration framework: `init_db` runs `src/db/migrate.py::ensure_schema`, which creates missing tables and then `ALTER TABLE ... ADD COLUMN`s any **nullable** model column an existing table lacks (types compiled for the engine's dialect, SQLite or PostgreSQL); a missing NOT NULL column raises instead. Constraints on an added column (e.g. the `source` CHECK) apply to newly created tables only.

**Quality gates (slice 21).**

- **Bundle budgets** (`npm run check:budgets`, in CI after the build): the initial JS (the entry plus its preloads, gzip) must stay at or under 160 KB (149.0 KB today, so at least 10 KB of headroom), and every route chunk at or under 120 KB. Routes are code-split (`src/routes.tsx`); only the prerendered landing is in the entry. Kept out of it on purpose: Framer Motion's layout/drag features (`motion/SharedElement.tsx`, loaded with /home and /result), the demo tour runner, the sign-in greeting and its speech, the sign-in pages, whole-page translation (non-English only), the offline-demo fixtures and the constellation's drawing loop. Every pull request gets a comment with the size delta against its base branch (`scripts/size-delta.mjs`; also in the job summary). To see what is in a chunk: `ANALYZE=1 npx vite build` writes `dist/stats.html` (treemap with gzip sizes) and `dist/stats.json`.
- **Lighthouse** (`BASE=... npm run lighthouse`, a CI job): `/`, `/home` and `/officer/queue`, mobile and desktop, against the production setup (FastAPI serving `frontend/dist` on the seeded demo database). Performance >= 90 on desktop and >= 80 on mobile, Accessibility >= 95, Best practices >= 95. Signed-in pages get their demo session written into the browser profile first.
- **Visual regression** (`npm run test:visual`, a CI job): `toHaveScreenshot` for 19 routes x day/night x 1440/1024/390 with `?motion=off`, plus element snapshots of the gauge, the waterfall and the ledger; at most 0.2% of pixels may differ. The API is answered from the recorded seeded demo and the clock is pinned, so nothing drifts. Baselines are per platform; the CI job has an "update baselines" switch to create the Linux set.
- **Resilience:** every route has its own error boundary (a chunk that fails to load after a redeploy offers Reload), unknown addresses get a 404 page, a banner shows while the browser is offline, and a failed read from the API (network error or 5xx) raises one toast with **Retry**, which reloads the current page's data. Every route has designed loading, empty and error states.
- **Coverage:** `tests/e2e/flows.spec.ts` covers the memo (including Retry after a failed load), the passport (range only; verify, and an unknown code), consent (each switch writes the full state; a refused write rolls back), ledger verification over the real seeded hash chain, and the live stream; `src/lib/recourse.test.ts` covers `recourseText`'s edge cases.

**The 90-second demo (slice 20).** **Run the 90-second demo** on the landing page or in the avatar menu's Demo group (or open `/?tour=1`) plays a typed script (`frontend/src/demo/script.ts`: steps of `{route, role, caption, notes, duration, beats}`): the landing (10 s) → Asha's Decision Theater (20 s) → the what-if moving her dot (15 s) → passport verification (10 s) → the officer's live board and an override with a reason that is never submitted (20 s) → the fairness lab's rule replay (10 s) → close (5 s). A spotlight follows each step's element; captions sit in a bar with pause (Space), skip (→), back (←), restart (R), exit (Esc) and **speaker notes (N)**. Time runs only while the step's page is ready, the tour is not paused and the tab is visible; exiting restores your session.

- **Reproducible seed:** `python scripts/seed_demo.py [--reset]` writes 12 applicants with fixed inputs and timestamps (`src/demo_seed.py`), including the too-close-to-call refer (DEMO-DASH), a clear approve and a clear decline; two seeds give the same ledger hashes, and the seed fails loudly if the served model moves the three anchor cases. `python scripts/seed_platform_demo.py [--reset]` adds the integrated Platform workspace: governance staff (AD-100, SP-101, CM-102), a published policy, six enterprises with ledgers, an assessment, a loan/repayment and a review workflow bound to Asha and Rohan.
- **Frozen research release:** `python -m src.cli train` writes `outputs/platform_research/{model.joblib,model_card.json,results.json,manifest.json}`; `deploy/selfcheck.py` verifies the SHA-256 manifest and the bundled `platform_data/` corpus before the image serves traffic.
- **Demo mode** (`DEMO_MODE=1`): `POST /api/demo/reset` re-seeds (30 s cooldown), the API is read-only (writes answer 403 except the stateless what-if/speech/research routes and sign-in), and every client is rate-limited (`RATE_LIMIT_PER_MIN`, default 120; 429 with `Retry-After`). `/api/health` reports the flags. Without demo mode, set `FIRST_ADMIN_EMAIL` and `FIRST_ADMIN_PASSWORD` to bootstrap the first Platform administrator.
- **Resilient mode:** if `/api/health` has not answered after 2.5 s, the app shows **Waking the server (up to a minute)** and keeps asking, with **Try again now** and **Use demo data now**. After a minute (at once with `?offline=1`, or when there is no API behind the host) `/api/*` is answered from `frontend/public/demo/fixtures.json`, recorded from the seeded demo by `scripts/record_demo_fixtures.py`, with a **Demo data** badge; writes are refused.
- **Deployment:** one container (`Dockerfile`, `deploy/start.sh`) or the Render blueprint (`render.yaml`); see `docs/DEPLOY.md` (also: static frontend + API, the QR code). The in-app QR (Demo → Open on your phone) and `frontend/scripts/make-demo-qr.mjs` both open `<url>/?tour=1`.
- **Recording:** `docs/DEMO_RECORDING.md` is a 2-minute shot list with what to say.

**Research lab (slice 19).** Each researcher route is its own page, every number read from the full `outputs/results.json` (or the quick run, flagged as under-powered):

- **`/research/model`:** model card and health, a reliability diagram with a draggable **"what does 70% mean?"** scrubber (it snaps to the served calibrator's ten held-out bins and says how many of those applicants repaid), and the **calibration-by-quarter timeline** with play / pause and a cursor. A quarter whose |mean predicted − observed| exceeds `config.DRIFT_ALERT_GAP` (0.03, about 2.5 standard errors at ~1,200 applicants a quarter, stated in `/api/research/results` as `monitoring`) raises an alert; 5 of the 15 quarters do.
- **`/research/fairness`, the Fairness Lab:** pick one of the four oracle worlds and the DP / EOD / CAL bars move to it; the M0 / M1 / M2 toggle shows the trade-off (the default rate among approved rural applicants, approval rates, gaps, AUC); the frozen flag rule replays step by step on the stored audit run ("|DP| = 0.106 > 0.05 and its 95% CI [−0.117, −0.097] excludes 0 (p < 0.05), so DP flags"), re-applying `src/fairness_audit.py`'s rule to the stored values (`replayRule` in `src/lib/research.ts`, checked against every stored verdict).
- **`/research/claims`:** the 34 claims as cards, a 34-segment ring labelled with the run it was checked against, filters by strand (A–E, plus M mitigation, R real data, X cross-checks), and a drawer with the evidence and the check's code location. `GET /api/research/claims` now returns each claim's `strand` and `code` (`file`, `line`, `function`, `source`).
- **`/research/audit`:** the officer ledger viewer, read-only (no links into the queue).
- **Provenance** on every lab page (`GET /api/research/provenance`): the run, the generator parameters (window, drift, seasonality, signal), every seed list by strand, the real datasets' sources, and the synthetic-data label.
- Every panel keeps its "What this means" and "What this does NOT show" lines.

**Officer console (slice 18).** The officer workspace is live end to end:

- **`/officer/overview`:** KPI tiles (pending refers, refers older than 24 h, approval rate, decisions written), a decision feed from `/api/stream/decisions` whose rows slide in as frames arrive, a band histogram and an ageing chart that re-read the database after each event (at most once a second, never while the tab is hidden), a needs-attention list, model health with a Stable / Drift badge, and a **Simulation** switch that calls `POST /api/sim/start|stop` (disabled, and says why, unless the API runs with `LIVE_SIM=1`).
- **`GET /api/officer/attention`:** pending refers bucketed by age (a REFER is pending until an override is recorded after it), plus open escalations and applicant review requests, each until an override follows it.
- **`POST /api/applicants/{id}/note`:** an officer note, or with `action: "escalate"` an escalation; a `note` row in the `audit_events` chain that never changes the decision.
- **Queue:** holds up to 10,000 applicants in a windowed table (only the rows in view are rendered; `aria-rowcount` keeps the full size), applies streamed decisions in place and highlights them, keeps **saved views** (filter + search, in this browser), and runs **bulk actions** (approve, decline, escalate) behind a reason template and a 10 s undo. Nothing is written until the undo window closes. `GET /api/applicants` now accepts `limit` up to 10,000 and reads in two queries.
- **Review mode** (`r` on the queue): full-screen focus over the refer backlog. `j`/`k` move; `1` approve, `2` decline, `3` escalate, each through a reason template; `u` undoes within 10 s; `Esc` leaves. A segmented ring shows how much of the backlog is done.
- **Case pane:** a **Neighbours** tab (the similarity map with the 5 nearest sampled applicants), and the **true waterfall**: every factor (none folded into "Other"), then margin → logistic → raw P → isotonic → calibrated P, with the additivity check (base + contributions = margin) computed from the response.
- **`/officer/compare?a=&b=`:** two cases' inputs feature by feature, both SHAP waterfalls on one axis from the shared base margin, and one sentence on why the decisions differ, built from the two explanations (`whyDiffer` in `src/lib/officer.ts`).
- **`/officer/audit`:** each hash chain drawn as a vertical chain (newest on top, filtered-out rows shown as gaps), filters by chain, kind and case reference (`GET /api/ledger/entries`), **Verify ledger** (`/api/ledger/verify`) with a check that travels up the links and a break marked where it is, and **JSONL export** (`GET /api/ledger/export.jsonl`). Each exported line is the exact hashed payload plus `id`, `index` and `row_hash`, so anyone can re-derive every hash offline (`tests/test_officer.py` does).

**Applicant pages (slice 17).** Every applicant placeholder is now a real page:
- **`/result`:** the shared gauge, "People like you" and the **Decision Theater**.
  - The theater is a 4-beat sequence inside the 1.2 s hero budget, driven only by the recorded score:
    1. the model's 7 signals gather as nodes;
    2. the bridge arch builds;
    3. the 95% band grows from the estimate and the marker settles;
    4. the reasons flow out as chips.
  - It plays once per session when it scrolls into view, can be skipped, and is static afterwards and under reduced motion.
  - "People like you" is the similarity map with the applicant's dot and the 5 nearest sampled applicants (`/api/whatif` position and neighbours). Hover or focus shows input differences, and never a neighbour's probability.
- **`/improve`:** the gap to the approval line, with the too-close-to-call zone shaded; the goal ladder (at most 3 steps, small changes flagged); and what-if sliders that move the would-be range and the applicant's dot live (one debounced `/whatif`).
- **`/consent`:** the three switches (every change, including a withdrawal, is a ledger event); data-source cards from `GET /api/me/data-sources` (UPI, recharge, GST: purpose, model inputs, retention per the demo policy in `config.DATA_SOURCES`, last sync); and the access timeline from `GET /api/me/timeline` (decisions as a direction only, never a probability).
- **`/help`:**
  - `POST /api/me/review-request` asks a person to review the decision. It is a ledger event, and answers 409 while consent for human review is withdrawn.
  - Also on the page: a glossary, an FAQ accordion and voice help.
- **Access logging:** the officer queue records `POST /api/applicants/{id}/access` when a case's reasons are opened, so "An officer viewed your reasons" is real.
- **Storage:** review requests and access events live in a new append-only, hash-chained `case_events` table, verified by `/api/ledger/verify`.
- **Welcome wizard:** localised. Choosing a language tile speaks a sample in that language. The consent step records a ledger event. The sources and result steps use the real API: the old invented "Likely approved / ₹2,00,000–2,40,000" preview and the bank-statement and bureau sources the model never used are gone.
- **`/home`:** the header rises before the tiles; the gauge needle springs on the snappy spring tokens; the range band grows out of the estimate by rotation (clipped halves, transform only); reasons stagger in; and Read aloud shows a live waveform while speaking.
- **Throughout:** everything is in all 7 locales, money uses Indian grouping (₹1,25,000), and dates are in the page language.

**Fintech experience (slice 16).** The brand layer lives in `src/brand/`:
- **Splash.** `Splash.tsx` plays once per browser session when the app opens. It never plays on the public website `/` or under reduced motion. The bridge tile scales in with one glow ring, then the wordmark rises letter by letter, all inside the 1.2 s hero budget. Click, Escape or Enter skips it.
- **Login hero card.** The login and landing hero is a **sample** Credit Passport as a 3D bank card (`PassportCard.tsx`, from `GET /api/public/landing`: scored by the served model from a synthetic bundle sample, held by nobody, so it has no verification code). It shows the 95% range and where the decision stands. It tilts toward the pointer (transform only) and floats at rest. Live figures float beside it as glass chips.
- **Sign-in panel.** A glass panel offers language chips (the panel and the greeting switch language at once), the sign-in form, and a "Greet me by voice" switch (slice 23 replaced the role picker with real accounts).
- **Greeting.** After sign-in, `Greeting.tsx` greets by first name in the chosen language ("नमस्ते, Meera", "Good evening, Rohan"). It adds one real line for the role: applications waiting from `/api/portfolio/summary` for officers, claims verified from `/api/research/claims` for researchers. It speaks through the same device-or-server voice as Read aloud and leaves on its own when the speech ends.
- **Signed-in app.** Glass surfaces over one fixed aurora light (`AuroraBackdrop.tsx`), and gradient primary actions.

Rules that keep this honest:
- The aurora is soft radial gradients moved by transform, never `filter: blur`. A per-frame blur stalled parallel test runs without a GPU, and it would do the same on low-end phones.
- `check-contrast.ts` now checks:
  - text on glass composited over every aurora stop;
  - page text where the aurora light reaches, at its full strength;
  - `--on-card` against every passport-card gradient stop;
  - `--on-accent` on both stops of the gradient buttons (126 checks).
- Browser automation skips the splash and the greeting unless a test opts in (`localStorage creditsetu-launch-fx = on`, or `?splash=on`), so other specs see pages as they are. `tests/e2e/launch.spec.ts` opts in.

**Public landing and the hero (slice 15; its constellation hero was replaced by the Credit Passport hero in slice 16, and the measurements below are of that earlier hero).** Signed out, `/` is a public landing and `/login` is the role picker over the same hero; signed in, both go to the role home. The hero, the **Setu Constellation**, is drawn from `GET /api/constellation`: one dot per sampled synthetic applicant (600), sized by its requested loan (`loan_amount`, the sampled row's own raw input, added to each point for this), coloured by its band at `--hero-node-alpha`, with lender hubs on the right and bridge arcs that pulse when the decision stream (`/api/stream/decisions`) reports a decision. Under the hero, a live strip shows decisions scored and median time to decision (`/api/portfolio/summary`, refreshed by the stream) and fairness checks passing (the registered `D / RQ5` fairness-audit claims). The five sections below (thin-file problem, how the bridge scores, a live BandGauge walking the real sampled applicants to a too-close-to-call case, the fairness-audit claims, the demo CTA) show only API figures. Text never sits on the field: the hero measures its text column and starts the dots past it (below 960px the field is a band above the text). Rendering: three DPR-aware canvases sized to the field. The links/arcs/hubs layer is painted once and moved by a CSS transform for the 12px parallax. The dots layer repaints its slow drift at 15fps (about 0.01px per frame, indistinguishable from 60) and also moves by transform. Only pointer glow and live pulses are drawn every frame, and nothing at all when there are none. The loop (`src/motion/useFrameLoop.ts`) stops when the tab is hidden or the hero is off-screen; reduced motion or no canvas gets the same layout as a static SVG. Routes are code-split (`src/routes.tsx`: `/` and `/login` in the entry chunk, every signed-in page prefetched while idle), and `npm run build` also prerenders the landing with `react-dom/server` into `dist/index.html`, shown at once on `/` for signed-out visitors so the first paint does not wait for the bundle.

Measured on this machine (Windows 11 laptop, Intel UHD Graphics; production build, 1440x900):

| | result |
| --- | --- |
| Hero frame rate | 60 fps, p95 frame 16.8 ms (idle and with the pointer moving; same on Chromium's software renderer) |
| Hero main-thread CPU | 5.5% idle, 13.3% with the pointer moving (5.9% of it script, the rest input handling); software renderer 6.8% idle. Percent of one core, from CDP `TaskDuration` |
| Lighthouse, desktop | Performance 100, Accessibility 100, LCP 0.6 s, CLS 0, TBT 0 ms |
| Lighthouse, mobile (slow 4G, 4x CPU, DevTools throttling) | Performance 94-98, LCP 1.8-1.9 s, CLS 0.021 |
| Lighthouse, mobile, default simulated throttling | Performance 90, LCP 2.9 s: the simulation replays a localhost trace in which the bundle had already run before first paint, so it charges the prerendered page for the script; the applied-throttling run above is the real one |
| e2e web vitals (`landing.spec.ts`) | LCP about 0.6 s, CLS 0.0003 |

Bundle: first-load JS 1,042 KB to 543 KB (312 to 162 KB gzip); all JS 1,113 KB (333 KB gzip, +21 KB gzip for the landing); CSS +6 KB; `index.html` +11 KB (the prerender). No new dependency. To re-measure: `npx -y lighthouse@12 http://localhost:4173/ --throttling-method=devtools` against `vite preview`.

**Page translation.** The language selector also translates visible text outside the bundled locale files. Supported Chrome desktop browsers use their on-device language pack. The local demo can serve the same fallback to other browsers after installing `requirements-translation.txt` and running `python scripts/setup_local_translation.py`. The fallback runs locally and uses a non-commercial NLLB model. Machine-translated legal excerpts should be checked against the original linked publication.

**Voice and languages (for applicants who cannot read or type comfortably).** The applicant home, My result, the gauge and the applicant navigation are translated into English, Hinglish, Hindi, Marathi, Tamil, Telugu and Kannada (`frontend/src/locales/*.json`; the six non-English locales stay marked `translation_reviewed: "pending"` until a native speaker signs off). Reasons come from the API's `reason_key`, so they follow the language too. Every card's **Read aloud** speaks in the page language: the browser's own voice when the device has one, otherwise the server voice from `POST /api/voice/tts` (`{"text", "lang"}` → WAV; `GET /api/voice/capabilities` says what is available). The server engine is chosen in `src/voice.py`: **Bhashini** (Government of India; natural voices and speech recognition) when `BHASHINI_USER_ID` and `BHASHINI_API_KEY` are set (optional `BHASHINI_PIPELINE_ID`, `BHASHINI_CONFIG_URL`; text and audio then go to Bhashini), else **eSpeak NG** (free, offline, private, robotic) when its binary is found via `ESPEAK_NG_PATH`, `PATH`, or `tools/espeak-ng/eSpeak NG/espeak-ng.exe`. The Docker image installs `espeak-ng`; on Windows without admin rights, extract the official MSI without installing it: `msiexec /a espeak-ng-X64.msi /qn TARGETDIR=%CD%\tools\espeak-ng` (from github.com/espeak-ng/espeak-ng/releases; `tools/` is git-ignored). Speaking a command uses the browser's speech recognition (Chrome and Edge understand all seven languages); without it, the mic records up to 7 s and `POST /api/voice/asr?lang=` transcribes it when Bhashini is configured (501 otherwise, and the mic says so). The command parser understands each language's own script, and each locale's hint buttons are tested to parse to the command they name.

**With Docker** (PostgreSQL + the API serving the dashboard):

```
cp .env.example .env        # then change POSTGRES_PASSWORD; every variable is documented there
docker compose up --build   # -> http://localhost:8000
```

The image (`Dockerfile`) uses Python 3.13 (the CI version), trains the served model at build
time, runs as an unprivileged user (`creditsetu`, uid 10001) and has a `HEALTHCHECK`
(`deploy/healthcheck.py`: `/api/health` must answer with the model loaded). It bakes in the
committed full experiment run, `outputs/results.json` (`python -m src.cli reproduce`, about 30
minutes, so it is committed rather than re-run on every build), so the research pages report
source **full**. Compose reads every secret from `.env` (`env_file`), builds the PostgreSQL URL
from them, health-checks both services, restarts them unless stopped, and keeps the database
in the named volume `creditsetu-pgdata`.

**Deployment check.** `scripts/smoke_check.py` checks a running deployment from the outside and
reports every check, failing on any. It covers:

- health, with the model loaded;
- the dashboard page and the bundled demo data;
- the security headers;
- a refused cross-site write;
- 401 and `no-store` when signed out;
- the API docs setting;
- "Try demo" sign-in, the model card, and 34/34 research claims passing on the full run;
- a refused write on the read-only demo;
- security.txt.

CI runs it twice. The `docker` job runs it against the freshly built image, configured as on
Render. The `deploy-smoke` workflow runs it against the live demo after each deploy (see below).

```
$ python scripts/smoke_check.py --base http://127.0.0.1:8012 --expect-commit $(git rev-parse HEAD)
PASS deployed commit: 1d6bc7bd8a79 is live
PASS health: status=healthy model=cs-v2-isotonic-crossfit-bef6533e-241df2 env=demo mode=public read-only demo
...
PASS read-only: writes refused: HTTP 403
WARN security.txt: HTTP 404: set SECURITY_CONTACT to publish it
OK: every check passed
```

**A slim source zip** (tracked files only, no `node_modules`, `.venv`, databases or test
baselines): `.\scripts\make_slim_zip.ps1` (PowerShell; `git archive`, built from a commit).
Line endings are set in `.gitattributes`: shell scripts, the Dockerfile, YAML and `.env` files
stay LF on every checkout (a CRLF `start.sh` or `.env` breaks the container), PowerShell scripts
stay CRLF.

## Hosted demo: two modes

Both modes run with `DEMO_MODE=1` and `APP_ENV=demo`. They run on synthetic data only, reseed the
demo on every start (`deploy/start.sh`) and offer passwordless **Try demo** sign-in.
`APP_ENV=production` refuses demo mode: it is for a lender's own data, and the reseed would wipe it.

| | Public demo (default) | Sandbox |
|---|---|---|
| Set | `DEMO_MODE=1` (`READ_ONLY` defaults to 1) | `DEMO_MODE=1`, `READ_ONLY=0` |
| Writes | refused with 403 by design; only side-effect-free calls (what-if, voice, regulatory chat) and sign-in work | saved, until the next restart reseeds the demo |
| On screen | a banner: "Public demo, read-only by design" | a banner: "Sandbox. Changes are saved until the server restarts" |
| For | anyone with the link: judges, the QR code on the slides | trying overrides, consent and scoring end to end, privately |

`render.yaml` deploys the public demo. It generates `SECRET_KEY`, health-checks `/api/health`,
and leaves `READ_ONLY` at its default. For a sandbox, deploy a second service from the same
blueprint with `READ_ONLY=0`, or run it locally:

```
docker build -t creditsetu .
docker run -p 8000:8000 -e APP_ENV=demo -e SECRET_KEY=$(python -c "import secrets;print(secrets.token_urlsafe(48))")   -e DEMO_MODE=1 -e READ_ONLY=0 creditsetu
```

**When the server is asleep or unreachable.** Render's free plan sleeps after 15 minutes idle.
The `keep-alive` workflow pings it every 10 minutes. If `/api/health` still takes more than
2.5 s, the dashboard shows **Waking the server (up to a minute)** and keeps asking. Visitors can
press **Try again now** or **Use demo data now**. After a minute it switches by itself to the
bundled recording of the same demo, with a **Demo data** badge, and refuses writes.

**After each deploy** the `deploy-smoke` workflow (badge above) waits until the live
`/api/health` reports the pushed commit. It then runs `scripts/smoke_check.py` against the live
URL and fails on any error. [docs/DEPLOY.md](docs/DEPLOY.md) has the checklist:

- the environment variables;
- the first deploy;
- rollback;
- the steps for demo day.

## Accounts and sessions (slice 23)

Every `/api` route needs a signed-in account except `/api/health`, `/api/auth/*`, `/api/verify/{code}` and `/api/public/*` (the landing's aggregate counts, fairness claims, model card, similarity map and a sample passport, plus a public stream of decisions without ids or probabilities).

- **Accounts.** `users` (opaque ULID `public_id`, role `applicant | officer | researcher`, display name, mobile / email / employee ID, argon2id `password_hash`, organisation, `created_at`, `last_login`). Applicants register themselves at `/register` with an **email address** (see *Email sign-up* below) and sign in with email + password; accounts made before email sign-up still sign in with their verified mobile. Staff are created **only** by `python scripts/create_staff.py create --role officer|supervisor|compliance|admin|researcher ...` (password from `STAFF_PASSWORD` or a prompt, never argv; operational roles get the desktop login, Platform profile and identity link in one transaction; see [docs/DEPLOY.md](docs/DEPLOY.md#more-staff) for the first-admin path), by an administrator in the app, or a one-time invite code from `scripts/create_staff.py invite` redeemed at `POST /api/auth/staff/redeem`; there is no self-service staff sign-up.
- **Sessions.** Two httpOnly, `SameSite=Strict`, `Secure` (`COOKIE_SECURE`, on by default) cookies: a 15-minute HS256 access JWT on `/api` and a 7-day opaque refresh token on `/api/auth` only, stored as SHA-256 and rotated on every `POST /api/auth/refresh`. A refresh token presented twice revokes its whole family (`refresh_reuse`); `POST /api/auth/logout` revokes it. The frontend never sees a token: `GET /api/auth/me` is the session, and a 401 is refreshed once and retried. `APP_ENV=production` refuses to start without a `SECRET_KEY` of 32+ characters or with `COOKIE_SECURE=0`.
- **Brute force.** Sign-in is rate-limited per client (`LOGIN_RATE_PER_MIN`, 429), 5 wrong passwords in a row lock the account for 15 minutes (423), and an unknown account costs the same argon2 work as a known one; both wrong-identifier and wrong-password give the same answer.
- **Authorisation** (`src/api/deps.py`). Applicants may read, score, rescore, consent and open the passport of **their own** applications only; officers see their organisation's queue, and only officers override, note or open case access; research routes need a researcher or officer. Anyone else's application is **404**, the same as an id that does not exist. URLs and responses carry ULIDs, never sequential ids.
- **Ledger.** Registration, sign-in, failed sign-in (a keyed hash of the identifier, no personal data), lock, sign-out, refresh reuse and staff creation are rows of a fourth hash chain, `auth_events`, covered by `GET /api/ledger/verify` and the audit viewer; consent and overrides record the signed-in actor.
- **Email sign-up and "Forgot password".** Language first, then email → a 6-digit code by email → name, password, an optional mobile number (unverified, checked only when filled in, never an identifier) → the welcome wizard → the application. `/forgot-password` sets a new password with a code from the same endpoint and ends the account's other sessions (applicants only; staff passwords are reset by an administrator).
  - *Endpoints.* `GET /api/auth/otp/status` (can this server send codes?), `POST /api/auth/otp` `{email, purpose: register|reset, language}`, `POST /api/auth/register`, `POST /api/auth/password/reset`, `POST /api/auth/login` `{email, password}`.
  - *Codes* (`src/otp/store.py`, table `otp_codes`): 6 digits from `secrets`, stored only as HMAC-SHA256 under `SECRET_KEY` with the address as a keyed hash (a leaked table gives neither); 5-minute expiry (`OTP_TTL_S`), 5 wrong tries then the code is dead (`OTP_MAX_ATTEMPTS`), 60 s resend cooldown, at most 5 codes per address per hour and 20 per client address per hour (`OTP_RESEND_COOLDOWN_S`, `OTP_MAX_PER_EMAIL_PER_HOUR`, `OTP_MAX_PER_IP_PER_HOUR`), single use.
  - *No reveal.* `POST /api/auth/otp` answers identically for every well-formed address and delivers after the response. A registered address asking to register gets an "you already have an account" email instead of a code; an unknown address asking for a reset gets nothing. A code is never in an API answer or a log, except with the demo-only console provider.
  - *Providers* (`OTP_PROVIDER`, `src/otp/providers.py`): `email` (SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`; STARTTLS on 587, SSL on 465, 10 s timeout), `console` (prints codes to the server log; only with `DEMO_MODE=1` and `APP_ENV` not production, refused otherwise), and documented stubs `msg91` and `firebase`. With no usable provider, start-up logs a warning naming what is missing and the sign-up page says **"Sign-up is unavailable on this server"**. The emails (`src/otp/templates.py`) exist in all seven app locales and give the code, its expiry and "ignore this if it wasn't you".
  - *Passwords* (`src/passwords.py`): `PASSWORD_MIN_LENGTH` (8) with a letter and a digit, not containing the email's name, and not a breached password: a bundled list of the most common leaked ones, plus the Pwned Passwords range API (k-anonymity, 5 hex characters of the SHA-1 leave the server) when `BREACHED_PASSWORD_CHECK=hibp`, the default in production, falling back to the list if the API is unreachable.
  - *Migration.* Emails are stored lower-cased and are unique case-insensitively (`ux_users_email_lower` on `lower(email)`); on start, `src/db/accounts.ensure_email_identity` lower-cases existing addresses and creates the index (idempotent), and stops with a clear error if two accounts differ only in letter case. `users.contact_mobile` is added by the additive migration.
  - *Setting it up.* Put the `SMTP_*` values and `OTP_PROVIDER=email` in `.env` (or the Render dashboard; `render.yaml` lists the names only). On the read-only public demo sign-up stays off; set `READ_ONLY=0` to allow it.
- **Try demo.** `/staff` has a visible **Try demo** switch that signs in the seeded demo users (Asha, applicant; Rohan, officer RM-114; Meera, researcher RS-201) through `POST /api/auth/demo-login` (and the governance staff through `POST /api/auth/demo-staff`). Passwordless demo sign-in exists **only when `DEMO_MODE=1`**: otherwise both endpoints answer 404 whatever `APP_ENV` is, `DEMO_LOGIN=0` switches it off on a demo, and `APP_ENV=production` refuses to start with it on. `docker compose` runs with `APP_ENV=production` by default (`COMPOSE_APP_ENV` overrides). `python scripts/seed_demo.py` creates them (password `DEMO_USER_PASSWORD`). The read-only public demo still allows signing in and out, not registering.
- **New applicants** go from `/register` into the 4-step welcome wizard; leaving its consent step (`POST /api/me/application`) records the consent and creates their own application from their connected data sources (in this prototype, one seeded draw from the synthetic generator) with the model's decision.
- **Tests.** `tests/test_onboarding.py` drives the real SMTP provider against a local `aiosmtpd` server: the code arrives and is never in an answer or a log, wrong code, expiry, lockout after 5 tries, resend cooldown and hourly caps, no reveal of registered addresses, forgot password, the console provider refused in production, an unconfigured server, STARTTLS / SSL selection, the migration and the breached-password check. `tests/test_auth.py`: IDOR (applicant A reading B is 404 on detail, passport, consent and rescore), expired / forged / `alg: none` / wrong-type tokens, the role claim not trusted, role escalation, lockout, rate limit, refresh rotation and reuse, logout, staff only by script or invite, production config, ledger chaining. Playwright `integration` project (`E2E_INTEGRATION=1`, the real API via `scripts/e2e_server.py`): register → wizard → home, officer sign-in → queue, wrong password, logout.

## Architecture

```mermaid
flowchart LR
  subgraph live["Live path (per applicant)"]
    A[Applicant features] --> M[Monotone XGBoost]
    M --> C[Centered isotonic calibrator<br/>time-aware cross-fit + embargo]
    C --> P{Decision policy<br/>approve / refer / reject}
    M --> S[Exact TreeSHAP<br/>+ top-k stability]
    P --> R[Constrained recourse<br/>≤3 features, improving only]
    P & S & R --> API[FastAPI] --> DB[(Append-only audit log<br/>PostgreSQL / SQLite)]
    API --> UI[React dashboard<br/>officer + applicant]
  end
  subgraph offline["Offline (batch)"]
    G[Synthetic generator<br/>drift + 4 oracle scenarios] --> E[Experiments A–E<br/>CIs over seeds / block bootstrap]
    E --> F[Fairness audit · recourse by group]
    E --> REP[results.json → figures → summary]
  end
```

The fairness audit is deliberately **not** in the live path. It runs on held-out populations (deep-dive Section 9).

## Headline results

Every statement below is a registered claim in [`src/claims.py`](src/claims.py), checked automatically against the results (**34/34 pass**; table in [research_plots/claims_report.md](research_plots/claims_report.md)). Comparisons are paired over independent seeds and are only claimed when the 95% interval excludes zero.

**Synthetic world (medium signal, held-out future)**

| | Result |
|---|---|
| Ranking | AUC **0.622** [0.601, 0.637]; ceiling 0.635. On this near-linear generator logistic regression is at the ceiling and XGBoost does not beat it (−0.004 [−0.005, −0.002]); reported as found |
| Calibration (RQ1/RQ2) | Ranking unchanged by construction. Brier skill +0.005 [+0.002, +0.009] and ECE −0.018 [−0.026, −0.010] vs uncalibrated; beats v1's random-fold method; Platt ≈ CIR. Significant at weak and medium signal, not at strong |
| Leakage control | With drift, a chronological split gives a materially different calibration picture than a random one (intercept gap 95% CI [−0.33, −0.24]) |
| Drift | The model **over-predicts** repayment for later applicants (calibration-in-the-large −0.18 [−0.27, −0.10]) |
| Recourse (RQ3) | Validity **100%**, coverage **84%**, 0 immutable violations (1,742 applicants) |
| **Recourse under measurement bias (RQ4)** | When the protected group is **equally creditworthy** but its activity is under-recorded (scenario 4), it still gets **3.5 pts less recourse coverage [0.7, 6.3]** over 5 independent seeds; the no-disparity control shows no gap. *The earlier single-seed claim of 18% costlier recourse in scenario 3 did not replicate and is withdrawn* |
| Audit vs oracle (RQ5) | 0/10 false alarms on benign scenarios, 10/10 introduced disparities flagged; measurement bias attributed correctly in 60% of runs (power curve reported) |
| Mitigation | Group recalibration (M1) removes the measurement-bias **calibration** gap but does **not** shrink a gap that reflects real risk. Equal-opportunity thresholds (M2) cut the gap (abs(EOD) −0.11 [−0.12, −0.10]) at a cost: +0.6 pts default rate among approved protected-group applicants. AUC unchanged |
| Robustness | Top-3 stability 0.93 [0.92, 0.94] at ±5%; noise controls 2.2% of importance (v1: 18–19%) |
| Cross-regime | Calibration and policy do **not** transfer to a shifted population (intercept +0.51 [+0.43, +0.59]); generalisation is not claimed |

**Real-data portability check** (same code, public non-Indian datasets, 10 split seeds)

| | Taiwan credit-card default (n = 30,000) | German credit (n = 1,000) |
|---|---|---|
| XGBoost vs logistic regression (AUC) | **+0.056 [+0.053, +0.059]**: boosting wins on real, non-linear data | +0.016 [−0.004, +0.036], not significant |
| Calibration | Small but significant Brier-skill gain; ranking unchanged | ECE gain not significant |
| Explanations / recourse | SHAP fidelity error 2e-6; recourse validity 100% | n/a |
| Audit on real attributes | Applicants under 26 approved **14.7 pts less** [13.6, 15.8], flagged in 10/10 splits; M2 shrinks it, M1 does not | reported |

Full tables: [research_plots/research_summary.md](research_plots/research_summary.md) (generated, never hand-edited). Figures: [research_plots/](research_plots/). How this relates to prior work, and the precise contribution statement: [docs/related_work_and_positioning.md](docs/related_work_and_positioning.md).

## Repository layout

```
src/
  synthetic_generator.py   Phase 1 generator (v2: drift, 48-month window, fairness scenarios)
  splits.py                chronological split + 180-day label embargo, expanding-window folds
  model.py                 CreditModel (one monotone XGBoost + calibrator), ModelBundle
  calibrate.py             centered isotonic (CIR) and Platt calibrators
  metrics.py               AUC, KS, Brier skill, ECE, calibration slope/intercept, block bootstrap
  decision.py              illustrative quantile thresholds + threshold sensitivity
  explain.py               TreeSHAP of the served model, top-k overlap stability, negative controls
  recourse_cost.py         weighted, range-normalised cost + validity rules (bounds, caps, direction)
  recourse_engine.py       sparse grid search + coverage/feasibility metrics
  fairness_audit.py        DP / EOD / group calibration gap, frozen flag rule, oracle runner
  mitigation.py            group-aware recalibration (M1), equal-opportunity thresholds (M2)
  real_data.py             Taiwan + German portability check (OpenML, cached in data/external/)
  claims.py                registry of every published claim + executable checks
  pipeline.py              the one generate → split → fit → decide path everything uses
  train.py                 builds models/creditsetu_model.joblib + outputs/model_card.json
  experiments.py           strands A–E + split check + cross-regime → outputs/results.json
  generate_research_plots.py, report.py, cli.py
  api/                     FastAPI app, schemas, scoring service, routes
  db/                      SQLAlchemy models (append-only ScoreLog), session, additive schema evolution
  live.py, simulator.py    in-process SSE event bus; seeded demo simulator (LIVE_SIM=1)
frontend/                  React + TypeScript + Recharts dashboard (Vite)
tests/                     pytest suite (generator, leakage, model, recourse, audit, API)
docs/                      proposal, deep-dive, decision records, verification findings
```

## Methodology changes since Phase 1, and why

Every change below was made for a stated reason and is documented in the code where it happens. The locked target definition, population, feature set and recourse weights are **unchanged**.

| Change                                                                                           | Why                                                                                                                                 | Where                          |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Generator gains temporal drift, seasonality and covariate drift (off by default)                 | v1 was stationary, so the chronological split could not detect anything (F11)                                                       | `synthetic_generator.py`       |
| Pipeline uses a 48-month application window (v1 default 730 days still reproduces byte-for-byte) | Each leakage-safe step costs a 180-day label embargo. On 24 months the model was left with ~1 month of observable labels            | `config.GENERATOR_PRESET`      |
| 180-day label embargo in every split and every calibration fold                                  | 35% of v1 training labels were unobservable at prediction time (F4, F6)                                                             | `splits.py`                    |
| One served base model + one calibrator, instead of `CalibratedClassifierCV`                      | v1's SHAP explained a different fold model than the one that scored (F12)                                                           | `model.py`                     |
| Centered isotonic regression instead of plain isotonic                                           | Plain isotonic collapsed weak-signal scores into ~40 plateaus, erasing ranking and the group differences the audit needs            | `calibrate.py`                 |
| Noise controls removed from the served model's features                                          | v1 served pure noise and its API schema disagreed with the model                                                                    | `MODEL_FEATURES`               |
| Monotone constraints + regularisation, tuned on a time-ordered validation slice                  | Noise took 18–19% of importance; recourse could "improve" by worsening a feature (F2, F16)                                          | `model.py`, `recourse_cost.py` |
| Thresholds = quantiles of served scores (illustrative), plus sensitivity analysis                | Fixed 0.65 / 0.45 approved 96–99% of applicants (F3)                                                                                | `decision.py`                  |
| Audit indirect-flag rule revised once (two-sided 0.02 → one-sided 0.01, larger audit population) | Under-powered and could not tell over- from under-scoring. Revised on **development seeds only**; the reported run uses fresh seeds | `fairness_audit.py`            |
| Top-k stability = overlap fraction, seeded, actionable features only                             | v1 used exact set match and perturbed noise columns (F13)                                                                           | `explain.py`                   |
| Audit log one-to-many and append-only, stores thresholds + model version, constrained values     | v1 could not re-score, could not reproduce a decision, accepted `'MAYBE-LOL'` (F15)                                                 | `db/models.py`                 |

v1's verification findings: [docs/CreditSetu_Code_Verification_Findings.pdf](docs/CreditSetu_Code_Verification_Findings.pdf). The archived v1 checker is [docs/review/verify_pipeline_v1.py](docs/review/verify_pipeline_v1.py).

## What this does not show

- That these behavioural features predict repayment for real Indian borrowers. The literature justifies the feature _family_, not this dataset.
- That XGBoost is the best model family. On this near-linear synthetic world logistic regression is at the ceiling; the choice rests on real-data literature and exact TreeSHAP.
- That any threshold is economically optimal. No cost model exists; thresholds are illustrative.
- A fairness finding about any real population. The groups are synthetic proxies.
- Causal recourse. Suggestions are feature-space changes, not guaranteed real-world actions.
- That the system beats manual underwriting. No such comparison is in the design.
