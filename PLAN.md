# QA Patrol: project plan

> **Working name.** An autonomous QA agent that tests a live web application (UI and API) on a schedule or after each deploy, triages what fails, and files clear, de-duplicated bug tickets in Azure DevOps. It calls an AI model only where AI adds value, so a run where everything passes costs **zero tokens**.

| | |
|---|---|
| Status | Plan v0.2. Phases 0–2 done (v0.1.0, v0.2.0, v0.3.0, 26–27 Nov 2026). Phase 1 still needs its three clean runs against the first real target |
| First ticket tracker | Azure DevOps Boards |
| Language | TypeScript on Node.js 22+ |
| License | MIT |

---

## 1. Problem

- After a deploy, broken features on a shared QA environment are often found by hand, sometimes days later.
- CI tests usually run against a fresh, seeded database. They miss problems that only show on a long-lived environment: data created by older versions, configuration drift, tenants or users created after a migration, a service that was not redeployed.
- Existing end-to-end suites often seed the database directly, so they cannot be pointed at a shared environment.
- Writing a good bug report takes time. Duplicate and vague reports waste even more.

## 2. Goal

Within an hour of a deploy, know whether the core functionality of the QA environment works, and have **one clear ticket per new problem**, with nobody watching and no AI spend on healthy runs.

**In scope (v1)**

1. Black-box checks against a live environment, through the UI and the public API only: page sweep, API read sweep, scripted feature flows.
2. Automatic triage: retry flaky failures, fingerprint each failure, group failures by root cause, de-duplicate against open tickets.
3. Bug tickets in Azure DevOps with repro steps, expected vs actual result, and evidence.
4. Safe on shared environments: read-only unless a sandbox tenant is configured, rate-limited, secrets never in the repo.
5. A product-neutral core. Everything about one application lives in a private target profile.

**Out of scope (v1)**

- Replacing unit or integration tests in CI.
- Load, performance or security testing.
- An AI model clicking through the app on every run.
- Assigning, closing or fixing tickets automatically.

**Direction.** A personal tool first, then open source, perhaps a hosted product later. So the core stays independent of any one ticket tracker, AI provider or hosting setup. Section 18 lists the ideas kept for later.

## 3. Design principles

1. **Deterministic first, AI at the edges.** Checks are plain code. The AI model is only called to write up *new* failures, under a daily token cap, with a template fallback.
2. **Quiet by default.** One ticket per root cause, a retry before reporting, a cap on new tickets per run, draft state, and a dry-run mode.
3. **Safe on shared environments.** Read first. Write only inside a dedicated sandbox tenant, with run-tagged test objects and guaranteed cleanup.
4. **Privacy.** Synthetic test data only. Secrets and personal data are masked in logs, screenshots and ticket text. The AI model sees error metadata, never page content.
5. **Public-safe.** The public repo holds no company hostnames, credentials, tenant names or internal documents.
6. **Facts before guesses.** A ticket keeps what was observed apart from what is suspected. A probable cause is never written up as the root cause.

### Where the "agent" is

QA Patrol is an agent because it runs on its own and makes decisions: it notices a new deploy, works out what failed and whether the failure is new, and chooses to file, comment or stay quiet. It remembers past runs in its state store. The AI model is one tool it uses for writing. It does not drive the browser, which keeps runs repeatable, cheap and trustworthy.

## 4. Architecture

```mermaid
flowchart LR
    SCH["Scheduler<br/>timer · deploy watcher · manual"] --> RUN["Runner<br/>qa-patrol run"]
    PRO[("Target profile<br/>private YAML + secrets")] --> RUN
    RUN --> GATE{"Health gate<br/>app up and<br/>login works?"}
    GATE -- no --> DOWN["One 'environment<br/>unavailable' ticket"]
    GATE -- yes --> SUITES["Check suites<br/>page sweep · API sweep<br/>flows · signals"]
    SUITES --> TRI["Triage + investigation<br/>retry · keys · group · history<br/>probes · dedupe · severity"]
    TRI <--> DB[("State store<br/>SQLite")]
    TRI -- new failures --> AI["Ticket writer<br/>template, or AI with token cap"]
    AI --> TRK["Tracker adapter<br/>Azure DevOps"]
    TRI -- known failures --> TRK
    TRI --> REP["Run report<br/>HTML + JSON"]
```

| Component | Job |
|---|---|
| Scheduler | Starts runs on a timer, from the deploy watcher (polls the app's version endpoint and starts a full run when it changes), or by hand |
| Runner (`qa-patrol run`) | Loads the target profile, takes the per-target run lock, runs the health gate and the suites, enforces rate limits |
| Target profile | Private YAML: URLs, roles, pages, API allowlist, flows, sandbox, tracker settings. Secrets come from the environment |
| Check suites | Page sweep, API sweep, feature flows, end-to-end signals (section 5) |
| Triage and investigation | Retry, normalize, compute check fingerprints and root-cause keys, group, compare with history and deploys, run follow-up probes, set severity and confidence, decide what happens to the ticket (section 6) |
| State store | A JSON file per target (SQLite once history grows or it runs as a service): runs, root-cause-key-to-ticket map, flaky-check history, later deploys seen, token use and an audit log |
| Ticket writer | Template by default. Optionally an AI model turns a new failure into a readable title and summary (section 8) |
| Tracker adapter | Azure DevOps first, a file adapter for dry runs, GitHub Issues and Jira later |
| Run report | HTML + JSON summary of every run. The exit code tells a pipeline whether the run passed |

## 5. Checks

### 5.1 Health gate (always first)

- Call the health URL and sign in with each configured role.
- If either keeps failing for 5 minutes, raise **one** "environment unavailable" ticket (or comment on the open one) and skip all other checks. An outage never turns into a hundred tickets.

### 5.2 Page sweep (read-only)

For every page in the profile (or found by walking the app's navigation menu), as each role:

- the page loads within its time budget and its main element appears (for example a heading or a table);
- no network call made by the page returns HTTP 5xx;
- no uncaught script errors or console errors (known noise can be allowlisted);
- no visible error banner or toast (configured texts such as "Something went wrong");
- in read-only mode, write requests sent by the page are blocked unless allowlisted (login, search). A page that writes data just by opening it is reported.

Every failing network call is recorded with its method, route template and status. Triage uses this to group failures.

### 5.3 API read sweep (read-only)

For every allowlisted `GET` route, as each role:

- the status is 2xx. Path parameters are filled from list routes (for example the first item's id);
- the response shape matches the OpenAPI schema if the app has one. Otherwise a stored shape baseline (keys and types, never values) is compared, and changes go to the report, not the tracker;
- latency stays within budget;
- contract checks: an unknown id returns 404, not 500, and a low-privilege role gets 403 on admin routes, not 500 and never 200.

Routes with side effects (downloads, exports, token creation, setup endpoints) are never called. Routes not on the allowlist are skipped.

### 5.4 Feature flows (writes, sandbox tenant only)

- Short scripted flows: create an object, check it appears, edit it, check again, delete it, check it is gone.
- Settings flows: read the current value, change it, check, then restore the original.
- Every test object is named with a run prefix (`qap-<runId>-...`). Teardown always runs, and a nightly sweeper deletes `qap-` leftovers older than 24 hours.
- A tenant guard refuses to run any flow unless the signed-in tenant is the configured sandbox.

### 5.5 End-to-end signals (later)

- A test machine triggers a real event (for example, it creates a file containing synthetic sensitive data), and the bot checks that the expected result appears in the portal within N minutes.
- Heartbeat freshness of test devices and background jobs.

### 5.6 AI exploratory run (later, optional)

- At most once a week, with a hard token budget, inside the sandbox tenant only. Suspected issues go to a "needs review" list and never straight into the tracker.

### 5.7 New checks

New checks can be drafted with an AI coding assistant at development time and reviewed by a person. That cost is paid once, not on every run. Later (section 18), QA Patrol may propose new checks itself, as YAML specs in the profile format. A proposed check runs in the sandbox first and is only added after a person approves it.

## 6. Triage

### 6.1 Flaky failures

- A failed check is retried once in the same run, in a fresh browser context.
- S1 failures (see 6.5) are filed after that retry. All others must also fail in the next run before they are filed.
- A check that keeps flipping between pass and fail is marked flaky in the report and is not filed.
- If an expected element is missing but there are no network or script errors, the failure is classed as "check may need an update". It goes to the report, not the tracker.

### 6.2 Two keys: check fingerprint and root-cause key

- **Check fingerprint:** identifies one failing check. `sha256(checkId + failureKind + normalized detail)`, shown as its first 10 characters.
- **Root-cause key:** identifies the underlying problem, and **tickets are keyed by it**. For a failing API call it is built from the method, route template and status (for example `GET /api/orders/:id 500`), so every page and role that hit that call shares it. A failure without a failing request (a script error, a missing element) uses its check fingerprint as its root-cause key.
- `failureKind`: `http_5xx`, `unreachable`, `script_error`, `timeout`, `assertion`, `contract`, `error_banner`.
- Normalizing: UUIDs, numbers, dates, emails and tenant names become placeholders. URLs become route templates (`/api/orders/:id`). Only the first line of an error message is kept.

### 6.3 Grouping by root cause

- Failures with the same root-cause key become **one** ticket, listing the affected pages, roles and check fingerprints.
- When the AI writer is on, it may suggest further merges. Grouping never depends on it.

### 6.4 Ticket lifecycle

| Situation | Action |
|---|---|
| New root-cause key | Create a draft bug |
| An open bug has the same root-cause key | Comment "seen again" at most once a day and count occurrences |
| The bug was resolved or closed, and the failure comes back | Create a new bug linked to the old one, tagged `possible-regression` |
| The failure stops | After 3 passing runs, comment "passing since run X" once. Never close the ticket |
| More new failures than the per-run cap | File the most severe ones up to the cap and list the rest in the run report |

The state store maps root-cause keys to ticket ids. Each run also reads the open bugs tagged `qa-patrol` and the `Root-cause key:` line inside each one, so nothing breaks if the state store is lost.

### 6.5 Severity (rule-based, no AI)

| Level | Examples | Azure DevOps Severity / Priority |
|---|---|---|
| S1 | Environment down, sign-in fails, a core page fails for every role, a low-privilege role can read admin data | 1 - Critical / 1 |
| S2 | API returns 5xx, a feature flow fails | 2 - High / 2 |
| S3 | Script errors, contract failures (500 instead of 404), slow pages | 3 - Medium / 3 |
| S4 | Minor UI warnings | 4 - Low / 4 |

### 6.6 Noise controls

- A cap on new tickets per run (default 5).
- Draft mode: new bugs stay in *New*, unassigned, tagged `qa-patrol` and `ai-triage`, until a person triages them.
- Dry run: tickets are written as Markdown files instead of being sent.
- A suppression file for known issues, each entry with an expiry date.
- A kill switch: one setting stops all filing.

### 6.7 Investigation before filing (no AI needed)

Before a ticket is filed, triage collects facts:

- **History:** when this root-cause key last passed and first failed, and whether an earlier ticket had the same key and how it was resolved.
- **Deploys:** which app version or build was live at the last pass and at the first failure (from the deploy watcher, phase 4).
- **Follow-up probes:** call the failing API directly, as another role, and check health again. This separates a UI problem from an API problem, and a permission problem from a crash.
- **Confidence:** `confirmed` (failed on retry and in the probes) and `probable` (failed, probes unclear) are filed. `inconclusive` goes to the report only. Flaky results and "check may need an update" are never filed (6.1).

The ticket's *Investigation* block lists the observed facts first, then any suspected cause, marked as a guess.

### 6.8 Learning from people

Each run reads how people closed earlier bot tickets. A ticket closed as *As Designed*, *Cannot Reproduce* or *Duplicate* (the names depend on the process template) makes the bot propose a suppression entry or mark the check as noisy. Nothing is suppressed until a person accepts it.

## 7. Bug ticket format

Azure DevOps fields used: `System.Title`, `Microsoft.VSTS.TCM.ReproSteps` (HTML), `Microsoft.VSTS.TCM.SystemInfo`, `Microsoft.VSTS.Common.Severity`, `Microsoft.VSTS.Common.Priority`, `System.AreaPath`, `System.IterationPath`, `System.Tags`, plus attachments and *Related* links. The work item type is configurable, because the Basic process uses *Issue* instead of *Bug*.

Example (template output):

```text
Title: [QA Patrol] Orders: GET /api/orders returns 500

Steps to reproduce
1. Sign in as an admin user.
2. Open Orders (/orders).

Expected:    the orders list loads.
Actual:      GET /api/orders returns HTTP 500 and the page shows "Something went wrong".

Affected:    Orders page, Dashboard (orders widget). Roles: admin, viewer
Environment: QA, app version 1.4.2 (if the app exposes one), run 2026-11-26T09:00Z
First seen:  2026-11-26 09:00 UTC, seen in 3 runs
Evidence:    screenshot, masked response excerpt

Investigation (facts)
- Last passed: run 2026-11-26T08:00Z on build 1.4.1. First failed: run 09:00Z on build 1.4.2.
- Direct call GET /api/orders as admin and as viewer: 500 both times. /api/health: 200.
- No earlier ticket with this key.
Suspected (a guess): a change to the orders API in build 1.4.2.
Confidence:  confirmed

Root-cause key: 7c1e04b9a2 (GET /api/orders 500)
```

Raw Playwright traces and HAR files contain cookies and auth headers, so they are **never attached as they are**. They stay with the run report (on the machine, or as a restricted pipeline artifact). Only masked excerpts go into tickets.

## 8. AI ticket writer (optional, budgeted)

- **When:** only for a new fingerprint that is about to be filed. Never on passing runs, and never twice for the same fingerprint.
- **Input:** check name, failure kind, normalized error, the failing request (method, route template, status), page title, steps. No page HTML, screenshots, response bodies or credentials.
- **Output:** strict JSON (title, summary, likely area, suggested merges), validated against a schema. Invalid output or any error falls back to the template.
- **Providers:** `none` (default, templates), `local` (any OpenAI-compatible server such as Ollama or a llama.cpp server: free, and data stays on the machine), `anthropic` (a small, fast model such as Claude Haiku 5.5), `openai`.
- **Per task, per target:** the profile picks a provider for each AI task (ticket writing now, more later) and says whether cloud providers may be used for that target at all. A failed local call never falls back to a cloud model unless the profile allows cloud use.
- **Budget:** per-run and per-day token caps, with usage logged. Over budget, the template is used.
- **Estimate:** about 1,500 input and 300 output tokens per new bug. Even 10 new bugs a day stays under 20,000 tokens, and most days use none.

```ts
interface TicketWriter {
  // Never throws: falls back to the template on error or when over budget.
  write(failure: FailureSummary): Promise<TicketDraft>;
}
```

## 9. Safety, security and privacy

- **Read-only by default.** In read-only mode the API client refuses everything except `GET` and `HEAD`, and the browser blocks write requests from pages unless they are allowlisted.
- **Writes** only with `mode: sandbox`, and only after the tenant guard passes.
- **Load:** rate limit (default 3 requests per second, 1–2 browsers) and off-peak schedules.
- **One run at a time:** a per-target lock stops a scheduled run and a deploy-triggered run from overlapping.
- **Audit log:** every action (ticket created, comment added, probe run, suppression proposed) is recorded with its time and reason.
- **Secrets** come from environment variables or the OS credential store, and from secret pipeline variables in CI. `.env` files and private target profiles are git-ignored, and a secret scanner (gitleaks) runs before every commit.
- **Tracker token scope:** Work Items (Read & Write) only, ideally on a dedicated bot account.
- **Test data** is synthetic: identifiers that pass format checks but belong to no one.
- **Masking:** emails, tokens, ids and identifier-like numbers are masked in logs, ticket text and excerpts. Screenshots taken on a shared tenant cover configured regions (Playwright's `mask` option). Unmasked screenshots are attached only from the sandbox tenant.

## 10. Tech stack

| Need | Choice |
|---|---|
| Language and runtime | TypeScript, Node.js 22+ |
| Browser and API testing | Playwright (browser + `APIRequestContext`) |
| Config and response validation | YAML + zod |
| State store | JSON file per target, written atomically (SQLite later if needed) |
| CLI and output | commander, console output plus a JSON run report (pino if it later runs as a service) |
| Tests for the bot itself | vitest, msw (mocked tracker API) |
| Packaging | Docker image based on the official Playwright image, plus a Compose file for the demo, from phase 0 |
| Tracker | Azure DevOps REST API 7.1 (work items, attachments, WIQL queries, comments) |

## 11. Repository layout

```text
qa-patrol/
├─ README.md
├─ PLAN.md
├─ package.json
├─ Dockerfile
├─ docker-compose.yml    # demo app + one patrol run
├─ src/
│  ├─ cli.ts             # qa-patrol run | sweep-leftovers | report
│  ├─ config/            # profile schema (zod), loader, secrets
│  ├─ runner/            # health gate, suites, retries, rate limit
│  ├─ checks/            # page-sweep.ts, api-sweep.ts, flow helpers
│  ├─ triage/            # normalize, keys, group, severity, lifecycle
│  ├─ investigate/       # history, deploy comparison, follow-up probes
│  ├─ writer/            # TicketWriter: template | local | anthropic
│  ├─ trackers/          # azure-devops.ts, file.ts (dry run), github.ts (later)
│  ├─ state/             # SQLite schema and queries
│  └─ report/            # HTML + JSON run report
├─ targets/
│  ├─ example/           # public profile for the demo app
│  └─ <private>/         # real targets: git-ignored
├─ examples/demo-app/    # small app with planted bugs that can be switched on
├─ test/
└─ .github/workflows/ci.yml
```

## 12. Target profile example

```yaml
# targets/example/profile.yaml
name: example
baseUrl: http://localhost:3000
health: /api/health
mode: read-only                # read-only | sandbox

deploy:                        # how the deploy watcher notices a new build
  versionUrl: /api/version     # optional
  watchWebBuild: true          # also watch the script files the sign-in page loads

auth:
  type: form                   # form | token
  loginPath: /login
  roles:
    admin:  { userEnv: QAP_ADMIN_USER,  passwordEnv: QAP_ADMIN_PASSWORD }
    viewer: { userEnv: QAP_VIEWER_USER, passwordEnv: QAP_VIEWER_PASSWORD }

pages:
  - { id: dashboard, path: /dashboard, expect: "h1" }
  - { id: orders,    path: /orders,    expect: "table", roles: [admin, viewer] }
errorTexts: ["Something went wrong", "Connection failed"]

api:
  allow:
    - GET /api/orders
    - GET /api/orders/:id
  params:
    id: { from: "GET /api/orders", path: "items[0].id" }
  deny:
    - GET /api/exports/*
  adminOnly:
    - GET /api/settings        # viewer must get 403

limits: { requestsPerSecond: 3, browsers: 1, newTicketsPerRun: 5 }

tracker:
  type: azure-devops           # azure-devops | file
  organization: <org>
  project: <project>
  workItemType: Bug
  areaPath: <project>\QA Patrol
  tags: [qa-patrol, ai-triage]
  tokenEnv: QAP_ADO_TOKEN
  dryRun: true

writer:
  provider: none               # none | local | anthropic | openai
  cloudAllowed: false          # never send this target's data to a cloud model
  dailyTokenCap: 20000
```

Since phase 1, profiles also take `envFile` (credentials from a git-ignored file), `vars` (values for `{placeholders}` such as `/{tenant}/findings`), sign-in `fields` and `captureHeaders`, a `pageSweep` block (time budgets, `defaultExpect`, `allowWrites`, `ignoreConsole`, `screenshotMask`) and `api.budgetMs`. `targets/example/profile.yaml` is the reference.

## 13. Roadmap

Every phase ends with a tagged release pushed to GitHub (`v0.1.0` after phase 0, `v0.2.0` after phase 1, and so on).

**Now: the MVP for the first real target**

| Phase | Scope | Done when | Effort (rough) |
|---|---|---|---|
| 0. Setup | Repo, CLI skeleton, profile schema, health gate, demo app with switchable planted bugs, Dockerfile and Compose file, CI for the bot | `qa-patrol run --target example` passes against the demo app in CI, and exits with code 2 when the demo app is down | 1–1.5 days |
| 1. Read-only checks | Sign-in per role, page sweep, API sweep, contract checks, results model, HTML/JSON report. (The response-shape baseline from 5.3 moves to phase 5, next to the deploy comparison.) | A full sweep of the first real target takes under 15 minutes, with no false failures in 3 runs in a row | 2–3 days |
| 2. Triage + dry run | Retry, check fingerprints and root-cause keys, grouping, severity, state store, Markdown ticket files | One week of dry runs reviewed: no duplicates, and every ticket understandable without asking | 2 days |
| 3. Azure DevOps filing | Create, attach, comment, link. Reconciliation, caps, kill switch, draft mode | Two weeks live in draft mode, with under 10% of tickets closed as "not a bug" | 1–2 days |
| 4. Scheduling | Scheduled task, deploy watcher, run lock, running from the Docker image | Two weeks running unattended | 1–2 days |
| 5. Investigation + learning | History, deploy comparison, follow-up probes, confidence labels, audit log, learning from closed tickets | Every filed ticket has an Investigation block, and planted regressions in the demo app are tied to the build that introduced them | 2–3 days |

**MVP = phases 0–5, about 10–13 working days:** read-only checks running unattended and filing investigated draft bugs into Azure DevOps. A dry-run review with the team after phase 2 decides whether live filing goes ahead.

**Later**

| Phase | Scope | Done when | Effort (rough) |
|---|---|---|---|
| 6. Sandbox flows | Tenant guard, flows, teardown, sweeper. Starts once a sandbox tenant exists | Flows pass on a healthy build, and no leftovers after a week | About 1 week, a few flows at a time |
| 7. AI ticket writer | Provider adapters, per-task choice, budget, cache, schema validation | Reviewers rate AI tickets at least as clear as template tickets, and usage stays under the cap | 2 days |
| 8. End-to-end signals | Test machine triggers, heartbeat checks | A broken event pipeline is caught within an hour | About 1 week |
| 9. Extras | GitHub Issues and Jira adapters, a daily digest (Teams, Slack or email), the ideas in section 18 | — | Later |

## 14. Testing the bot itself

- Unit tests for normalizing, fingerprints, grouping, severity and the lifecycle table.
- Tracker adapter tests against recorded Azure DevOps responses.
- End-to-end test on the demo app: switch on 3 planted bugs and expect exactly 3 tickets from the file tracker. Run again and expect no new tickets. Switch the bugs off and expect "passing" comments after 3 runs.

## 15. Success measures

- Time from deploy to ticket: under 1 hour.
- False tickets (closed as "not a bug" or "cannot reproduce"): under 10%.
- Duplicate tickets: none in a normal week.
- Coverage: every menu page, every allowlisted `GET` route, and the agreed key flows.
- Read-only sweep: under 15 minutes.
- AI tokens: zero on passing runs, and always under the daily cap.
- Real bugs caught before anyone reported them.

## 16. Risks

| Risk | Mitigation |
|---|---|
| Too many noisy tickets, so people ignore the bot | Grouping, retry plus second-run confirmation, cap per run, draft mode, suppression file, kill switch |
| The bot damages shared QA data | Read-only default, method guard, tenant guard, run-prefixed objects, teardown and sweeper |
| UI changes break the checks | Stable selectors (test ids, roles, labels), page list taken from the navigation menu, a few valuable flows rather than many, the "check may need an update" class |
| Secrets or personal data leak through tickets | Masking, no raw traces or HAR files in tickets, synthetic data, AI sees metadata only |
| Extra load on QA | Rate limit, 1–2 browsers, off-peak schedule |
| An outage floods the board | Health gate files a single ticket |
| New deploys go unnoticed (no version endpoint, deploys done by hand) | The deploy watcher also watches the web build, and timed runs are the fallback |
| AI cost grows | AI off by default, daily cap, one call per fingerprint, template fallback |
| Sign-in uses MFA or SSO | A dedicated bot account without MFA on QA, a saved browser session, or API tokens if the app supports them |
| Company information ends up in a public repo | Product-neutral core, git-ignored private profiles, secret scanning before every commit |

## 17. Needed before starting, and open decisions

1. **App knowledge:** the page list (or a navigation menu the bot can walk) and the API route list (an OpenAPI file or the app's route table).
2. **Accounts on the target:** a bot user for each role now. A sandbox tenant with an admin user before phase 5.
3. **Tracker access:** a token with Work Items (Read & Write), ideally for a bot account, the area path and iteration for bot tickets, and one person who triages the draft tickets.
4. **Team agreement** for a bot to file tickets on the shared board.
5. **Where it runs:** a scheduled task on a workstation first, later a pipeline agent that can reach QA.
6. **Schedule:** for example an hourly smoke run, a full run after each deploy, and the nightly sweeper.
7. **AI provider:** decide after phase 3, with real tickets to compare.
8. **Repository:** decided 26 Nov 2026: private for now, MIT license. Going public is a separate decision.

## 18. Later ideas (not in the MVP)

- **Test proposals:** find pages, routes and roles without checks, and propose YAML check specs. They run in the sandbox first, and a person approves them.
- **Fix suggestions:** only with explicit permission to read a repository. Point at the likely files and draft a patch in an isolated workspace, and a person decides whether a pull request is opened. It never merges or deploys. The code owner must approve before any source code is shared with a model.
- **AI-assisted investigation** for complex cases: local models for sensitive data, cloud models only where the profile allows.
- **Dashboard and multi-project management.**
- **Hosted version:** PostgreSQL, tenant isolation, object storage, separate execution workers, sign-in and billing.
- A database-backed job queue, worker recovery and OpenTelemetry come with a long-running service, not before.
