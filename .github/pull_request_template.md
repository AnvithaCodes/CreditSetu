## What and why

<!-- One or two sentences: the change and the reason (issue / finding id). -->

## How it was verified

<!-- Paste the real output (counts), not "tests pass". -->

- [ ] `python -m pytest -q` (backend; includes the regulatory recall@3 gate in `tests/test_legal_gold.py`)
- [ ] `cd frontend && npm run test` (Vitest)
- [ ] `npm run lint && npm run check:contrast && npx tsc -b && npm run build && npm run check:budgets`
- [ ] `npm run test:e2e -- --grep-invert @visual` with `E2E_INTEGRATION=1` (integration project included)
- [ ] `npm run test:visual` if the UI changed (update baselines through the CI workflow input `update_visual_baselines`, never by hand)
- [ ] `npm run lighthouse` if pages or bundles changed (mobile perf >= 80, a11y >= 95, best practices >= 95)

## Checklist

- [ ] One logical change; a test proves it (and fails without it)
- [ ] No secrets, `.env` files, local databases, `models/` or `outputs/` artifacts committed
- [ ] Permissions: new endpoints declare who may call them; new admin-explorer tables have an explicit researcher policy (default deny)
- [ ] New runtime imports are in `requirements.txt` / `dependencies` (build and test tools in dev)
- [ ] Docs (`README.md`, `docs/DEPLOY.md`, `.env.example`) updated for new settings or behaviour
- [ ] Tests added or removed: `TESTS.md` and the README test line regenerated with `python scripts/gen_tests_md.py --only <suites>` (CI fails if they are stale; its `tests-md` artifact has the fixed files)
- [ ] Screenshots attached for visible UI changes (light and dark, 1440 and 390)
