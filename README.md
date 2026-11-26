# QA Patrol

An autonomous QA agent that tests a live web application (UI and API) on a schedule or after each deploy, triages what fails, and files clear, de-duplicated bug tickets. A run where everything passes uses no AI tokens.

> **Status: phase 0 of the [plan](PLAN.md).** Project setup, target profiles, the health gate, the run report and a demo app with planted bugs. Sign-in, page and API checks come in phase 1.

## Try it

Needs Node.js 22 or later.

```bash
npm install
npm run demo                              # demo app on http://127.0.0.1:4510
npm run patrol -- run --target example    # in a second terminal
```

Switch on planted bugs to see failures. With `down`, the run stops with exit code 2:

```bash
DEMO_BUGS=down npm run demo               # PowerShell: $env:DEMO_BUGS="down"; npm run demo
```

Or run the whole demo in Docker:

```bash
docker compose up --build --abort-on-container-exit --exit-code-from patrol
```

## Commands

| Command | What it does |
|---|---|
| `qa-patrol run --target <name>` | Runs the checks in `targets/<name>/profile.yaml` and writes `out/runs/<run id>/report.json` |
| `qa-patrol run --profile <file>` | Same, with a profile file from anywhere |
| `qa-patrol validate --target <name>` | Checks a profile without running anything, and lists missing environment variables |

`--base-url <url>` overrides the profile's base URL, and `--out <dir>` changes the output folder.

Exit codes: `0` all checks passed, `1` failures found, `2` environment unavailable, `3` configuration or usage error.

## Target profiles

A profile describes one application: its URL, health check, roles, pages, API routes and where tickets go. See [`targets/example/profile.yaml`](targets/example/profile.yaml) and PLAN.md section 12.

- Real targets go in their own folder under `targets/`. Git ignores everything there except `targets/example/`, so URLs and settings of real environments never reach the repository.
- Profiles never hold secrets, only the names of the environment variables that do.
- The API allowlist only accepts `GET` and `HEAD` routes, so a sweep can't change data.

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

## Development

```bash
npm run typecheck
npm test
npm run build
```

On Windows, `npm test` goes through `scripts/vitest.mjs`, which works around Vitest failing in folders whose drive letter is lowercase (`c:\`).

## License

[MIT](LICENSE)
