// The submit gate: auto-submit only when every safety condition holds, else
// defer and (where relevant) flag a manual action.
import type { FillReport } from './driver.js';

export interface GateOptions {
  dryRun: boolean;
  submit: boolean;
}

export interface GateDecision {
  submit: boolean;
  reason: string | null;
  requiresManual: boolean;
}

export function evaluateGate(report: FillReport, opts: GateOptions): GateDecision {
  if (opts.dryRun) return { submit: false, reason: 'dry-run', requiresManual: false };
  if (!opts.submit) return { submit: false, reason: 'submission disabled in config', requiresManual: false };

  if (report.blocked) {
    return { submit: false, reason: 'the form blocked submission — a required field is unfilled', requiresManual: true };
  }

  const rows = report.rows;

  const failed = rows.filter((r) => r.status === 'failed');
  if (failed.length) {
    return {
      submit: false,
      reason: `unverified/failed fields: ${failed.map((r) => r.label).slice(0, 3).join('; ')}`,
      requiresManual: true,
    };
  }

  const requiredConsent = rows.filter((r) => r.required && r.consent && r.status === 'blank');
  if (requiredConsent.length) {
    return { submit: false, reason: 'required consent/decision boxes left for you', requiresManual: true };
  }

  const requiredBlank = rows.filter((r) => r.required && (r.status === 'blank' || r.status === 'skipped'));
  if (requiredBlank.length) {
    return {
      submit: false,
      reason: `required fields unfilled: ${requiredBlank.map((r) => r.label).slice(0, 3).join('; ')}`,
      requiresManual: true,
    };
  }

  if (report.hasAssessment) {
    return { submit: false, reason: 'assessment/test step present — needs you', requiresManual: true };
  }

  return { submit: true, reason: null, requiresManual: false };
}
