# QA Patrol

An autonomous QA agent that tests a live web application (UI and API) on a schedule or after each deploy, triages what fails, and files clear, de-duplicated bug tickets. A run where everything passes uses no AI tokens.

> **Status: phase 2 of the [plan](PLAN.md).** Read-only checks (health gate, sign-in, page sweep, API sweep), then triage: failures grouped by root cause, run history, and Markdown ticket files. Filing into Azure DevOps comes in phase 3.

## What a run checks

1. **Health gate:** the health URL must answer 2xx. If it doesn't, the run stops as "environment unavailable" instead of reporting every page as broken.
2. **Sign-in:** each role signs in through the real login form. A refused login is not retried, so a wrong password can't lock the account.
3. **Page sweep:** every page, as every role allowed to see it. A page fails on a 5xx from any call it makes, a script error, a visible error message, a missing expected element, a slow load, or a write it sends while loading. In read-only mode those writes are blocked, so the app's data never changes.
4. **API sweep:** every allowlisted `GET` route, as every role, rate-limited. It also checks that an unknown id gets a 4xx (not a 500) and that a non-admin role is refused on admin-only routes.

A failed check gets one fresh retry. If it passes then, it counts as flaky: reported, never filed.

Every run writes `report.json` and `report.html` (issues first, then every check, with screenshots) to `out/runs/<run id>/`.

## Triage and tickets

After the checks, failures are grouped by **root cause**: every page and role that hit the same failing call (`GET /api/orders 500`) becomes one issue. Each issue gets a severity by rule (S1 for an unavailable environment, failed sign-in or a permission leak; S2 for server errors, broken pages and error messages; S3 for script errors, slow responses and contract slips) and a decision:

| Situation | What happens |
|---|---|
| New S1 issue | Ticket filed at once |
| New S2/S3 issue | Waits; filed if it fails again in the next run |
| Ticket already open | At most one "seen again" comment a day |
| Ticket was closed and the failure is back | New ticket, linked to the old one, tagged `possible-regression` |
| Failure stopped | After 3 passing runs, one "passing again" comment. Tickets are never closed by the bot |
| Flaky check, or a missing element with nothing else wrong | Reported, not filed |
| More new tickets than `limits.newTicketsPerRun` (default 5) | The most severe are filed, the rest wait for the next run |

For now tickets are Markdown files in `out/tickets/<target>/`; set `status: closed` in a file's header to close one. Every ticket ends with a `Root-cause key:` line, so the bot recognises its own tickets even if its history file (`out/state/<target>.json`) is lost.

To silence a known issue for a while, add `suppress.yaml` next to the profile:

```yaml
- key: 7c1e04b9a2          # the key hash from the ticket, or the full key text
  until: 2026-12-31
  reason: fix is in progress
```

`--no-tickets` (or `QAP_FILING=off`) still triages and reports, but writes no tickets or comments.

## Try it

Needs Node.js 22 or later.

```bash
npm install
npx playwright install chromium           # once
npm run demo                              # demo app on http://127.0.0.1:4510
npm run patrol -- run --target example    # in a second terminal
```

Switch on planted bugs to see failures, for example:

```bash
DEMO_BUGS=orders-500,viewer-leak npm run demo   # PowerShell: $env:DEMO_BUGS="orders-500,viewer-leak"; npm run demo
```

Or run the whole demo in Docker:

```bash
docker compose up --build --abort-on-container-exit --exit-code-from patrol
```

## Commands

| Command | What it does |
|---|---|
| `qa-patrol run --target <name>` | Runs the checks in `targets/<name>/profile.yaml` |
| `qa-patrol run --profile <file>` | Same, with a profile file from anywhere |
| `qa-patrol validate --target <name>` | Checks a profile without running anything, and lists missing environment variables |

Options for `run`:

| Option | Meaning |
|---|---|
| `--base-url <url>` | Use another base URL than the profile's |
| `--var name=value` | Set a profile variable, for example `--var tenant=acme` (repeatable) |
| `--suite pages,api` | Choose what runs after the health gate; `--suite health` runs the gate alone |
| `--only <text>` | Only pages and API routes whose id or path contains the text |
| `--headed` | Show the browser window |
| `--no-tickets` | Triage and report, but write no tickets or comments |
| `--out <dir>` | Output folder (default `out`) |

Exit codes: `0` all checks passed, `1` failures found, `2` environment unavailable, `3` configuration or usage error.

## Target profiles

A profile describes one application: its URL, health check, sign-in, roles, pages, API routes and where tickets go. See [`targets/example/profile.yaml`](targets/example/profile.yaml) and PLAN.md section 12.

- Real targets go in their own folder under `targets/`. Git ignores everything there except `targets/example/`, so URLs and settings of real environments never reach the repository.
- Profiles never hold secrets, only the names of the environment variables that do. `envFile: .env` loads them from a git-ignored file next to the profile; variables already set in the shell win.
- `{placeholders}` such as `/{tenant}/findings` are filled from `vars`, or from `--var` on the command line, so one profile can serve several environments.
- The API allowlist only accepts `GET` and `HEAD` routes, and `api.deny` patterns (`GET /api/*export*`) keep risky routes out even if someone adds them.

## Demo app

[`examples/demo-app`](examples/demo-app) is a small app with sign-in, two roles (`admin`/`admin-pass`, `viewer`/`viewer-pass`), three pages and a JSON API. Set `DEMO_BUGS` to a comma-separated list of planted bugs:

| Bug | Effect |
|---|---|
| `down` | Every request returns 503 (environment unavailable) |
| `orders-500` | `GET /api/orders` returns 500, so the Orders page and the Dashboard widget break |
| `missing-404` | `GET /api/orders/<unknown id>` returns 500 instead of 404 |
| `viewer-leak` | The viewer role can read `GET /api/settings` (should get 403) |
| `console-error` | The Dashboard page throws a script error |
| `slow-orders` | `GET /api/orders` takes 3 seconds |
| `write-on-load` | The Dashboard page sends a POST as soon as it opens |
| `flaky-orders` | `GET /api/orders` fails with 500 on every other call |

## Development

```bash
npm run typecheck
npm test          # unit tests, plus browser runs against the demo app
npm run build
```

On Windows, `npm test` goes through `scripts/vitest.mjs`, which works around Vitest failing in folders whose drive letter is lowercase (`c:\`).

## License

[MIT](LICENSE)
