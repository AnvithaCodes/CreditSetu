# Contributions

Who built what in CreditSetu, in plain words. Each section describes only what the repository can show: commits made from that member's own GitHub account, plus the two project records named below. Anything git cannot show is marked as such, so the member can add it through their own pull request.

## The team

From the Phase 1 presentation ([docs/Phase1_EL_5thsem.pptx.pdf](Phase1_EL_5thsem.pptx.pdf)). Mentor: Prof. Saraswathi Govind Datar (CSE).

| Member | GitHub account | Commits in this repository |
|---|---|---|
| Anvitha Bhat A | [AnvithaCodes](https://github.com/AnvithaCodes) (repository owner) | none in the current history |
| Divya | [DIVYA-7481](https://github.com/DIVYA-7481) | 37 distinct commits, 2026-12-02 to 2026-12-09 |
| Rajath V Shanbhogue | [rajath-sh](https://github.com/rajath-sh) | 5 commits, 2026-11-29 |
| Adarsh K R | [adarsh-akr](https://github.com/adarsh-akr) | 1 commit, 2026-12-09 |

Counted with `git shortlog -sn --no-merges --all` on 2026-12-09, after removing repeated copies of the same commit (some branches were rebuilt). The history starts on 2026-11-29. [.github/CODEOWNERS](../.github/CODEOWNERS) says the history was rewritten on that date. Work from before it is not in this repository, so no commit count here covers it.

## Anvitha Bhat A (AnvithaCodes)

- Owns the GitHub repository.
- No commit in the current history comes from this account.
- CODEOWNERS names Anvitha as the reviewer for:
  - the research pipeline: the synthetic data generator, model, calibration, explanations, fairness audit, experiments and recourse cost;
  - CI, deployment and the repository settings.

  CODEOWNERS says it was drawn from the history before the 2026-11-29 rewrite. That history is not here, so this document cannot describe the work itself.

*To be completed by Anvitha: the modules, tests, documents and design work behind those areas.*

## Divya (DIVYA-7481)

**Security and access control** (2026-12-02):
- Applicants can no longer score themselves; scoring is staff-only.
- Passwordless demo sign-in works only in demo mode.
- Enterprises are archived instead of deleted, and a refused change gives its real reason.
- A staff-account script creates every staff role in one step.
- The researcher Data Explorer masks personal data, caps rows and denies access by default.
- Security headers on every response, with the Content-Security-Policy rolled out in report-only mode first and then enforced.
- An origin check on every state-changing API call (CSRF).
- Sign-in slowdowns per client and identifier instead of account-wide lockouts.

**Regulatory search** (2026-12-02):
- Better matching of section headings, tolerance for typos, and lending synonyms.
- A 40-question accuracy check.

**Performance and tests:**
- A lighter first load: languages load on demand, and the animation engine and landing sections load later.
- Linux and Windows screenshot baselines.
- Dependency upgrades, CODEOWNERS and the pull request template.

**Design and screens** (2026-12-03 and 2026-12-04):
- Brought one design system to every page, with simpler navigation and the "Ask Setu" launcher.
- Built the landing page: colours, illustration slots, live impact counters, seven languages.
- Built the role screens: applicant home, data-source sync, tracking, officer overview cards, financing tabs.
- Replaced the frontend with the upgraded Setu design. The commit says it came from an archive (`CreditSetu-upgraded.zip`); who made that design is not recorded in git.

**Demo, voice and data** (2026-12-03 and 2026-12-04):
- A showcase data set and launcher.
- A fix to the Observatory search path.
- A walk-through recorder and per-role walk-through videos with read-aloud sound.
- Natural Indian-language voices.
- A field verification map with district workload and visit checklists.
- Twelve months of varied demo data.

**Onboarding and test reliability** (2026-12-09, on the `feat/upgraded-ui` branch):
- Sign-up with a one-time code sent by email.
- A first download about 30 KB smaller, with a size budget in CI.
- TESTS.md generated from real test reports and checked in CI.
- The flaky end-to-end tests fixed: animations off in tests, fake clocks instead of waits, every network call stubbed.

## Rajath V Shanbhogue (rajath-sh)

- **2026-11-29, "Integrated all the features with visuals and RAG":** the first commit in the current history. It adds the whole project as it stood then: 642 files covering:
  - the research pipeline;
  - the API and the dashboard;
  - the integrated Platform suite;
  - Setu Copilot and the regulatory document corpus;
  - the documents in `docs/`;
  - CI.

  Because it all arrived in one commit, git cannot say who wrote which part.
- **The same day:** fixed the frontend CI checks (and removed the Docker Compose CI job), fixed end-to-end tests, fixed the Lighthouse gzip and backend timing checks, and pre-loaded the result page from the applicant home so the score gauge can animate between them.
- **What CODEOWNERS says** (drawn from the earlier history):
  - Rajath owns the Platform suite, Setu Copilot, the regulatory corpus and its evaluation tests.
  - Rajath shares ownership of the synthetic data generator, model, calibration and explanations.

*To be completed by Rajath: what inside the first commit was Rajath's own work.*

## Adarsh K R (adarsh-akr)

- **2026-12-09, "Add Android app support and improve demo workflows"** (on `main`; not yet merged into `feat/upgraded-ui`):
  - an Android app built with Capacitor, with its icons and splash screens;
  - API and WebSocket addresses that work inside the app;
  - downloads that work on the phone;
  - voice changes for the app;
  - changes to the Observatory and the officer queue and audit screens;
  - temporary review requests on the read-only public demo, with the matching changes to the demo, applicant and officer API routes and small test updates.

*To be completed by Adarsh: anything not visible in git.*

## Not attributable from git

These arrived inside the 2026-11-29 commit, so git does not say who wrote them:
- the proposal and Phase 1 documents in `docs/` (proposal, literature review, data-source decision, model selection, mentor explainer, code-verification findings, presentation);
- `DESIGN.md`;
- `proj_explanation.md`;
- the research write-ups.

Their authors can claim them in their own section.

## Keeping this document honest

- **Your section is yours.** Each member edits their own section, from their own GitHub account, through a pull request that the others can review. Don't write another member's section for them; leave a note in the pull request instead.
- **Point to evidence.** Name the commits, pull requests, files or documents behind each claim. For work that is not in git (research, writing, design, testing by hand), say what it was and where it lives.
- **Commit your own work yourself.** Never make commits on someone else's behalf, and never make commits only to show activity. If two people built something together, the person who commits adds a `Co-authored-by:` line for the other.
- **Never rewrite history.** No rebasing or force-pushing shared branches to change who appears as the author of a commit.
- **Check it yourself:**

  ```sh
  git shortlog -sn --no-merges --all              # commits per account
  git log --all --no-merges --author=<account> --stat
  ```
