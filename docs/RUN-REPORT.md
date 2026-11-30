# Autonomous run report — 2026-11-10 22:42 → 00:42

Two hours unattended, five full cycles. This file records what the run did, what it
could not do, and what changed in the code because of it.

Log: `state/supervisor-20261110-224247.log` · script: `scripts/supervise.sh`

## Outcome

**3 applications submitted**, all real and confirmed on the portal:

- **Estágio MTC** — Estágio de Informática (Desenvolvimento de sistemas), Belo Horizonte
- **GIRO.TECH** — Desenvolvedor Backend Pleno, Remoto
- **Starian** — Pessoa Desenvolvedora Fullstack Java/React/Node.js Pl, Remoto

The portal holds 90 applications, of which 46 are with the company.

**0 further submissions were possible.** Every remaining candidate fails for a reason
that needs you or needs the inbox — listed below. Nothing was submitted to a company
it did not belong to, and no duplicate application was created.

## What each cycle did

1. Read both inboxes — failed every time (see *Mail* below).
2. Walked all 90 Gupy applications, finishing every completable draft.
3. Discovered ~1,128 postings, scored the new ones, applied to the shortlist.
4. Rewrote `docs/NEXT-STEPS.md`.

`npm run finish` needed a login at the start of cycles 2–5; a transient LinkedIn
security check was hit each time and recovered on the retry added during this run.

## Bugs found and fixed while running

These were found by watching real cycles, not by reading code. Each has a test.

1. **Gupy dropdowns never closed (the big one).** Every Gupy application reached
   "Onde você encontrou essa vaga?", selected the right option, then stalled — the
   listbox stayed open, the click on *Salvar e continuar* landed on the popup, and the
   wizard reported "form did not advance". It blocked 5 of 5 Gupy applications. After
   the fix, 3 of those 5 submitted.
2. **Duplicates were possible.** The draft pass logs under `gupyapp:<id>` and sets
   status by company name; the portal says "GIRO.TECH" while discovery stored
   "GIRO.TECH - Tecnologia para originação e distribuição de crédito.". The exact-match
   update missed, and the next cycle resubmitted the same job. Gupy rejected the retry,
   so no duplicate appeared on the portal. Now: prefix-aware reconciliation *and* a
   check against the attempt log before any submission.
3. **Futile retries.** `needs_manual` jobs were retried every cycle. With mail
   unreadable, that meant resubmitting iFood/Stone and mailing a fresh code each time.
   Now a job whose history shows a mail gate is skipped while mail is unreadable.
   The filter had to scan *all* attempts, not the latest — a dry-run had overwritten
   the reason and hid the gate.
4. **`isConfigured` meant "some text is present".** An account password pasted into an
   app-password slot made the tool believe it could read mail, which defeated fix 3.
   It now requires a credential that could actually authenticate.
5. **Ungroundable jobs cost money every cycle.** Scraped boards (Programathor, Vagas)
   carry titles but no posting body, so 11 jobs per cycle were scored, shortlisted, and
   then refused by the driver for having no description. They are now filtered at the
   scoring gate and the stale rows were retired.
6. **Transient Gupy login.** A LinkedIn security check appeared at the start of nearly
   every cycle and cleared on a second attempt. `ensureGupyLogin` now retries once.

Typecheck clean; 102 tests pass (up from 97 at the start of the run).

## What still needs you

### 1. Mail — the reason iFood and Stone cannot finish

Both forms are filled correctly and stop on an 8-character code mailed to
`gabriel.chaves.tech@gmail.com`. The app passwords in `config/mail.env` are your
**account** passwords (8 and 11 characters); Google rejects those for IMAP and an app
password is always 16.

Create them at https://myaccount.google.com/apppasswords (2FA must be on), paste into
`config/mail.env`, then run `npm run mail -- check` followed by `npm run resume:all`.
The run will read the code, type it, and submit without further input.

**Change those two Google account passwords** — they are currently written to disk in
plain text and were echoed into the session log.

### 2. Company tests — 5, each a timed single sitting

- **Cresol** — Fit Cultural · https://cresolcarreiras.gupy.io/candidates/applications/773903430
- **Lefosse** — Teste de Inglês · https://lefosse.gupy.io/candidates/applications/773896869
- **B4A** — Teste B4A, 17 min · https://b4a.gupy.io/candidates/applications/769916098
- **Stefanini** — Mapeamento Comportamental · https://stefanini.gupy.io/candidates/applications/756832958
- **Starian** — Mapeamento de Habilidades (Mindsight) · https://starian.gupy.io/candidates/applications/775172771

### 3. Two applications blocked on facts the KB does not hold

Both were refused rather than answered with an invention — the right call, but they
need your words:

- **Stefanini — Analista Desenvolvedor PL**: *"você tem experiência com Quarkus?"*
  The KB has Java/Spring but never mentions Quarkus. Answer honestly, or add it to
  `jobsearch/kb/kb.yaml` if true.
  https://stefanini.gupy.io/candidates/applications/775173231
- **Energisa — Estágio em Projetos e Infraestrutura TI**: *"Qual sua disponibilidade
  de horário?"* No class-shift availability is recorded.
  https://estagioenergisa.gupy.io/candidates/applications/775172616

### 4. One board the filler cannot drive

**Brex — Software Engineer, Internship 2027** failed with "no submit or advance button
found" on every cycle. The Brex careers URL redirects into an embedded Greenhouse
application the driver does not recognise.
https://www.brex.com/careers/8935242002?gh_jid=8935242002

### 5. Nothing to do

The 37 support/help-desk drafts stay untouched by design. Clear them with **Desistir**
on Gupy, or finish them with `npm run finish -- --include-off-target`.

## Cost

Model spend for the two hours: **$0.2981** of the $1.00 daily cap. The cap is enforced
in the runner, not by discipline, so an unattended run cannot overspend.
