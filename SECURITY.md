# Security

CreditSetu is a student research prototype. The public demo runs on synthetic data and is read-only. Still, a weakness in sign-in, sessions or access control matters, and we want to hear about it.

## Reporting a vulnerability

Please report privately. Do not open a public issue or pull request.

- The deployed server publishes its contact at `/.well-known/security.txt` (RFC 9116), set by the `SECURITY_CONTACT` environment variable.
- If no contact is published, write directly to a maintainer listed in [.github/CODEOWNERS](.github/CODEOWNERS).

Tell us what you found, how to reproduce it, and what an attacker could do with it. Please give us a reasonable time to fix it before you talk about it publicly.

## Security checks in CI

[.github/workflows/security.yml](.github/workflows/security.yml) runs on every pull request, on pushes to `main` and `ui-v3`, and weekly, because new advisories appear without any change to our code.

| Check | What it scans | Fails on |
|---|---|---|
| `pip-audit` | `requirements-postgres.txt` (what the Docker image installs, including `requirements.txt`) and `requirements-translation.txt` | a high, critical or unrated advisory |
| `npm audit --omit=dev` | the dashboard's production JavaScript dependencies | a high, critical or unrated advisory |
| `gitleaks` | every commit in the history, not only the current files | any secret |

[scripts/security_gate.py](scripts/security_gate.py) makes the dependency verdict. pip-audit gives no severity, so the gate looks each Python advisory up on [OSV](https://osv.dev) and uses the GitHub advisory's rating. An advisory with no rating fails, and so does one the gate could not look up: a scan that could not decide is not a pass. Low and moderate findings are listed in the job summary without failing it. Dev-only JavaScript tools (Vite, Vitest, Playwright and so on) are not scanned, because they never reach users.

The gitleaks report hides the secret itself (`--redact`); it names only the commit, file, line and rule.

## The reviewed allow-lists

A finding passes only through a reviewed entry in [.github/security/](.github/security/). Changes there are reviewed by the code owners.

- **Dependencies:** [audit-allowlist.toml](.github/security/audit-allowlist.toml). Each entry names the ecosystem, package and advisory, why it does not affect CreditSetu (or why the risk is accepted while no fix exists), who reviewed it, and when. An entry lasts at most 90 days. After that the gate fails until someone reviews it again or the dependency is upgraded. An entry that no longer matches anything is flagged for removal.
- **Secrets:** [gitleaks-ignore](.github/security/gitleaks-ignore). Each entry is one exact finding fingerprint (commit, file, rule, line) under a `# Reviewed YYYY-MM-DD: why` note, so a new match in another place still fails. Only false positives belong here, such as test-fixture passwords. A real secret that reached git history must be rotated: deleting it from the files does not remove it from history.

## Built-in protections

- **Sign-in and sessions:** argon2id password hashes, a 15-minute access token, a rotating refresh token, and `httpOnly`, `SameSite=Strict` cookies. Repeated wrong passwords slow down that client only ([src/security.py](src/security.py)).
- **CSRF:** unsafe `/api` methods are accepted only from allowed origins ([src/api/origin_guard.py](src/api/origin_guard.py)).
- **Security headers** on every response: Content-Security-Policy, HSTS over https, `X-Frame-Options`, `nosniff`, `Referrer-Policy` and `Permissions-Policy` ([src/api/security_headers.py](src/api/security_headers.py)).
- **CSP violation reports** go to `POST /api/csp-report`. They are logged one line per violation, with query strings removed from URLs and script samples dropped, and never stored ([src/api/security_endpoints.py](src/api/security_endpoints.py)).
- **`Cache-Control: no-store`** on every API response to a signed-in request, and on every response that sets a cookie. Personal data never lands in a browser, proxy or CDN cache.
- **Rate limits** per client on the whole API, and a read-only mode for the public demo.

## Renewing security.txt

`Expires` is set in `SECURITY_TXT_EXPIRES` in [src/config.py](src/config.py). RFC 9116 asks for less than a year ahead. `tests/test_security_endpoints.py` fails once the date has passed, as a reminder to check the contact and this policy and then move the date forward.
