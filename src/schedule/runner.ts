// The runner: discover -> score -> shortlist -> apply, one job at a time, with a
// hard daily budget stop. Idempotent enough to resume after a crash.
import { discover } from '../discovery/index.js';
import { scoreJob, passes, type ScoreResult } from '../match/score.js';
import { loadProfile } from '../profile/index.js';
import { getConfig } from '../config.js';
import { LlmClient } from '../llm/client.js';
import { openPersistentContext } from '../browser.js';
import { applyToJob } from '../apply/driver.js';
import { notify } from '../notify/desktop.js';
import * as store from '../store/index.js';
import type { JobPosting } from '../types.js';
import { pace } from './pacing.js';

export interface RunOptions {
  headless?: boolean;
  dryRun?: boolean;
}

export async function runOnce(opts: RunOptions = {}): Promise<void> {
  const cfg = getConfig();
  const profile = loadProfile();
  const dryRun = opts.dryRun ?? cfg.apply.dry_run;
  const submit = cfg.apply.submit && !dryRun;

  const client = new LlmClient({
    apiKey: cfg.env.apiKey,
    baseUrl: cfg.llm.baseUrl,
    model: cfg.llm.model,
    pricing: cfg.llm.pricing,
    onSpend: (usd) => store.addSpend(usd),
  });

  if (!cfg.env.apiKey) {
    console.error('No DEEPSEEK_API_KEY. Add it to config/.env (see config/.env.example).');
    return;
  }

  const overBudget = () => store.spendToday() >= cfg.budget.capUsdPerDay;
  if (overBudget()) {
    console.log(`Budget cap reached for today (${store.spendToday().toFixed(4)} USD). Stopping.`);
    return;
  }

  const runId = store.startRun();
  const counts = { discovered: 0, scored: 0, shortlisted: 0, submitted: 0, deferred: 0, failed: 0 };

  console.log('Discovering…');
  const jobs = await discover();
  for (const j of jobs) store.upsertJob(j);
  counts.discovered = jobs.length;
  console.log(`Discovered ${jobs.length} jobs.`);

  const shortlist: { job: JobPosting; score: ScoreResult }[] = [];
  for (const job of jobs) {
    if (overBudget()) {
      console.log('Budget cap reached during scoring. Stopping.');
      break;
    }
    if (counts.scored >= cfg.match.maxJobsPerRun) break;

    const r = await scoreJob(client, job, profile.kb);
    counts.scored++;
    if (r.skipped) {
      store.setStatus(job.id, 'skipped');
      continue;
    }
    store.setScore(job.id, r.score, r.rationale, passes(r.score) ? 'shortlisted' : 'skipped');
    if (passes(r.score)) {
      counts.shortlisted++;
      shortlist.push({ job, score: r });
    }
  }
  console.log(`Scored ${counts.scored}, shortlisted ${counts.shortlisted}.`);

  if (!shortlist.length) {
    store.finishRun(runId, counts);
    return;
  }

  const context = await openPersistentContext({ headless: opts.headless });
  try {
    for (const { job, score } of shortlist) {
      if (overBudget()) {
        console.log('Budget cap reached during apply. Stopping.');
        break;
      }
      await pace();
      store.setStatus(job.id, 'applying');
      console.log(`Applying to ${job.title} @ ${job.company} (${job.apply_url})`);

      const outcome = await applyToJob(context, job, score, client, {
        dryRun,
        submit,
        attachResume: cfg.apply.attach_resume,
      });

      if (outcome.result === 'submitted') {
        counts.submitted++;
        store.setStatus(job.id, 'submitted');
        console.log(`  ✓ submitted`);
      } else if (outcome.result === 'already_applied') {
        store.setStatus(job.id, 'skipped');
        console.log(`  ✓ already applied`);
      } else if (outcome.result === 'needs_manual') {
        counts.deferred++;
        store.setStatus(job.id, 'needs_manual');
        notify('job_find_apply — action needed', `${job.title} @ ${job.company}: ${outcome.reason}`);
        console.log(`  ⚠ needs you: ${outcome.reason}`);
      } else if (outcome.result === 'deferred') {
        counts.deferred++;
        store.setStatus(job.id, 'needs_manual');
        if (!dryRun) notify('job_find_apply — deferred', `${job.title}: ${outcome.reason}`);
        console.log(`  — deferred: ${outcome.reason}`);
      } else {
        counts.failed++;
        store.setStatus(job.id, 'failed');
        console.log(`  ✗ failed: ${outcome.reason}`);
      }

      store.logApplication({
        job_id: job.id,
        url: job.apply_url,
        company: job.company,
        role: job.title,
        result: outcome.result === 'submitted' ? 'submitted' : outcome.result === 'failed' ? 'failed' : 'deferred',        reason: outcome.reason || undefined,
        report: outcome.report ? JSON.stringify({ rows: outcome.report.rows, adapterId: outcome.report.adapterId }) : undefined,
      });
    }
  } finally {
    await context.close().catch(() => {});
    store.finishRun(runId, counts);
  }

  console.log(`\nRun complete: ${JSON.stringify(counts)}`);
}
