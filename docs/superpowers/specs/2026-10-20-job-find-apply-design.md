# job_find_apply — autonomous job search + apply agent

## Goal

An autonomous agent that finds relevant software/AI jobs across Brazilian job boards
(Gupy, greenhouse boards, in-house career sites), applies to them as Gabriel would,
and alerts him only when a manual step is required (assessment/test, login, CAPTCHA).

Success is measured by: jobs discovered → matched → applied with no fabricated
information, plus a complete application log and reliable alerts for anything that
needs a human.

## Decisions (locked)

| Question | Decision |
|---|---|
| Submission autonomy | As autonomous as possible; human pulled in only for manual steps |
| Discovery | Auto-search + apply, fully hands-off |
| Architecture | External browser manipulation, not an extension |
| Codebase | New repo `job_find_apply` (do not extend jobfill/ or AutoApply) |
| Browser + login | Chromium via Playwright, persistent profile, one-time manual login |
| LLM | DeepSeek (`deepseek-chat`), OpenAI-compatible endpoint |
| Notifications | System `notify-send` only (no Telegram in v1) |
| Budget | Paid OK; hard daily cap; deterministic passes stay free |

## Stack

- **Node + TypeScript**, Playwright (Chromium persistent context), better-sqlite3,
  DeepSeek via OpenAI Node SDK (or plain `fetch`).
- **Reason for Node over Python**: the fill engine (`matchers`, `schema`, `prompts`,
  `validate`, `fields`) already exists in JS in `/Documents/jobsearch/jobfill/lib/`
  with 60 passing tests. Porting is near-verbatim; Python would mean re-transcribing
  tested code. The only adaptation is replacing `browser.*`/content-script messaging
  with Playwright's `page.evaluate()`.

## Repo layout

```
job_find_apply/
  src/
    profile/     load kb.yaml + archetypes.yaml + secrets.yaml (read-only from /Documents/jobsearch/kb)
    discovery/   gupy.ts, greenhouse.ts, sources.ts, normalize.ts
    match/       score.ts
    fill/        matchers.ts, fields.ts, prompts.ts, schema.ts, validate.ts  (ported)
    apply/       driver.ts, submit-gate.ts
    schedule/    runner.ts, pacing.ts
    store/       sqlite.ts
    notify/      desktop.ts
    cli/         index.ts (run | pause | status | retry | apply <url> | dry-run)
  config/
    settings.yaml   thresholds, schedule, sources, budget
    .env            DEEPSEEK_API_KEY, DEEPSEEK_MODEL, BUDGET_CAP_USD_PER_DAY
  tests/
    matchers.test.ts, score.test.ts, apply fixtures (greenhouse HTML reused)
  docs/superpowers/specs/   this file
```

## Components

### profile
Reads the existing KB (`/Documents/jobsearch/kb/kb.yaml`, `archetypes.yaml`,
`secrets.yaml`) — the single source of truth, never duplicated. Exposes a typed
profile: identity, experience, skills, form_answers, archetypes, and the sensitive
BR fields (CPF/RG) isolated behind a marker so they can never reach a prompt or a log.

### discovery
Two sources, both free public JSON — no HTML scraping, no paid search API in v1.

- **Gupy** (`portal.api.gupy.io`) — covers Itaú (`vemproitau.gupy.io`) and thousands of
  BR companies. Search by role terms with pagination. (Endpoint shape to be verified
  against the live API at implementation — first milestone.)
- **Greenhouse** (`boards-api.greenhouse.io/v1/boards/<token>/jobs?content=true`) —
  covers iFood (`ifoodcarreiras`) and others.

`sources.ts` holds the seed list: role search terms (derived from KB positioning:
AI Engineer, Machine Learning Engineer, Software Engineer, Data Engineer, plus PT
equivalents) and greenhouse board tokens (seed `ifoodcarreiras`; expandable).

`normalize.ts` maps both into one `JobPosting`:
`{ id, title, company, location, remote?, description, apply_url, source, posted_at, seniority_hint }`.

### match
Two stages, cheapest first (same principle as the existing fill engine):

1. **Free deterministic filter** — drop obviously wrong jobs (on-site abroad, senior
   levels outside trainee/junior/pleno, requires relocation), keyword overlap against
   KB skills.
2. **DeepSeek score** — job title + description vs a condensed profile → 0–100 score +
   one-line rationale + extracted stack. Cached per job id. `score >= threshold` (default
   70) → shortlist.

### fill (ported from jobfill/lib)
`matchers.ts` (bilingual label regex), `fields.ts` (DOM-shape-agnostic inventory:
shadow roots, `div[role=combobox]`, `radiogroup`, `contenteditable`), `prompts.ts`
(the three prompts + schemas), `schema.ts` (JSON Schema validation), `validate.ts`
(source-citation + invented-claim scan). Runs via `page.evaluate` in page context;
LLM calls made from Node (no more content-script CSP constraint).

Preserve the invariants: adapter → regex → LLM (only for what the first two missed);
every fill read back off the page; derivation allowed, invention not; amber (derived)
never green; consent/terms/data-sharing never auto-answered.

### apply
`driver.ts`: navigate to `apply_url` in the persistent context → detect login wall
(attempt known paths, else mark `needs_manual` + alert) → run fill → verify → hand to
submit-gate.

`submit-gate.ts`: auto-submit only when ALL hold, else record reason + alert:
- zero **red** fields (page rejected a value)
- zero unanswered required fields
- no consent/terms/data-sharing checkbox untouched
- no assessment/test step detected

Resume PDF is auto-attached (low risk, required for a complete application).

### schedule
`runner.ts`: a long-running process, one job at a time with human-like pacing
(`pacing.ts`: random delays between actions). Jobs move through a persisted state
machine: `discovered → scored → shortlisted → applying → submitted | failed |
needs_manual | skipped`. Crash-resume: every transition is written to SQLite before
the next action, so a restart resumes mid-run. Trigger: periodic (default every 6h)
and on-demand via CLI.

### store
SQLite (`jobs`, `applications`, `runs`). Dedup on `job.id`. The application log is the
audit trail: what was filled, amber/red status, submit decision, timestamp.

### notify
`desktop.ts`: `notify-send` (Linux). Fired on: assessment/test required, manual login,
CAPTCHA, unfillable required field, session expired, budget cap reached.

### cli
`run`, `pause`, `resume`, `status`, `retry <jobId>`, `apply <url>`, and `--dry-run`
(never submits; prints what it *would* do).

## Data flow

```
discovery → normalize → dedup(store) → match(stage1 free, stage2 DeepSeek)
  → shortlist → apply(driver → fill → verify → submit-gate) → log + alert
```

## Security

- `.env`, the persistent Chromium profile (contains live Google/LinkedIn/Gupy
  sessions), SQLite, and logs are git-ignored.
- CPF/RG never enter a prompt, fill only by exact deterministic match, and are
  stripped from every log/diagnostic.
- DeepSeek key lives only in `.env`.
- Note: the persistent profile directory is a credential store. This machine has no
  FDE (plaintext ext4) — the profile is exposed to anyone with the disk, same as the
  rest of the plaintext data. Accepted; documented.

## Cost control

- Hard daily cap (`BUDGET_CAP_USD_PER_DAY`, default $1) — runner stops submitting
  when reached.
- Deterministic passes (adapters + regex) cost nothing; LLM only for what they miss.
- Scoring cached per job id; capture/mapping at temp 0, compose at temp 0.3.
- Realistic estimate: well under $0.01 per job on `deepseek-chat`.

## Error handling

- Per-job try/catch; a failure logs and continues, never crashes the run.
- CAPTCHA detection → pause + alert.
- Expired session / login wall → alert "re-login needed".
- Rate limiting + human pacing to reduce anti-bot flags.
- Resume from persisted state after any crash or `pause`.

## Testing

- Reuse `test-matchers.js` (50 label patterns) as-is against the ported matchers.
- Discovery: fixtures of Gupy + greenhouse JSON.
- Match: fake the DeepSeek API; assert the contract (temp, caching, threshold).
- Apply: Playwright headless against saved ATS form fixtures (greenhouse fixture
  already exists in `/Documents/jobsearch/tools/`).
- Submit-gate: unit tests for each gate condition.
- Tracer bullet: one real job in `--dry-run`, then one real auto-apply.

## Verification (agent-driven, autonomous)

The building agent is expected to test heavily and autonomously, not just write code
and hand it over. Concrete obligations:

- **Live discovery**: run discovery against the real Gupy + greenhouse APIs and show
  that real, relevant BR jobs come back. Not mocked.
- **Live fill**: drive the persistent-profile Chromium against a real Gupy form and a
  real greenhouse form in `--dry-run`, and iterate until fill reports zero red fields
  and zero unanswered required fields. The agent uses both Playwright and the desktop
  (screenshot/click/type) tools to observe and drive the browser.
- **Submit-gate**: prove each defer condition fires (consent box, assessment step,
  rejected value) rather than assuming it does.
- **Resilience**: kill the runner mid-run and confirm it resumes from SQLite without
  re-applying a job already submitted.
- **Budget**: confirm the cap actually stops the run when reached.
- **Alerts**: confirm `notify-send` fires for each manual-step trigger.

### Acceptance criteria ("works as intended")

1. Discovery returns live BR jobs (Gupy + greenhouse) with apply URLs, no scraping
   breakage, dedup working.
2. Match scores are sane (relevant jobs score above the threshold, obviously wrong
   ones below) with a human-readable rationale.
3. Fill engine fills a live Gupy form and a live greenhouse form correctly in
   dry-run — zero red, zero unanswered-required, derived answers marked amber.
4. Submit-gate auto-submits clean applications and defers + alerts on every
   manual-step condition.
5. The runner survives a crash and resumes without double-applying.
6. No fabricated claim reaches a form (validator catches an injected lie in a test).
7. CPF/RG never appear in any prompt, log, or diagnostic.

The only step that is *not* autonomous is the very first real submission: that one
goes out under Gabriel's name, so it happens once, after a dry-run review, with
explicit confirmation — after which the bot runs unattended.

## Milestones

1. Scaffold repo, KB loader, SQLite, CLI skeleton.
2. Discovery (Gupy + greenhouse) verified against the real APIs.
3. Match scoring.
4. Port fill engine to Playwright; reuse tests.
5. Apply driver + submit-gate + success detection.
6. Scheduler + resume state machine.
7. Notifications + application log.
8. Dry-run + budget cap + kill switch.
9. Tracer bullet (dry-run, then one real auto-apply).

## Non-goals (v1)

- Telegram/email alerts (system notifications only; add later).
- LinkedIn automation (permanent-ban risk, already documented in the jobsearch repo).
- Any paid search API (Gupy + greenhouse free JSON cover the BR market).
- A web UI (CLI + notifications only).
