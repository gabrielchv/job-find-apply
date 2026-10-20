// Configuration: settings.yaml (operational knobs) + .env (secrets).
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');

function parseEnvFile(p: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(p)) return out;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq < 0) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[k] = v;
  }
  return out;
}

interface SettingsShape {
  kb_dir: string;
  resume_dir: string;
  resume_en: string;
  resume_pt: string;
  llm: { base_url: string; model: string; pricing_usd_per_1m: { input: number; output: number } };
  match: { threshold: number; max_jobs_per_run: number };
  schedule: { interval_hours: number; min_delay_ms: number; max_delay_ms: number };
  budget: { cap_usd_per_day: number };
  discovery: {
    search_terms: string[];
    greenhouse_boards: string[];
    gupy: { base: string; page_size: number };
    max_pages_per_term: number;
  };
  apply: { dry_run: boolean; submit: boolean; attach_resume: boolean; resume_lang: 'auto' | 'en' | 'pt' };
  notify: { command: string };
}

export interface Config {
  root: string;
  kbDir: string;
  resumeDir: string;
  resumeEn: string;
  resumePt: string;
  llm: {
    baseUrl: string;
    model: string;
    pricing: { input: number; output: number };
  };
  match: { threshold: number; maxJobsPerRun: number };
  schedule: { intervalHours: number; minDelayMs: number; maxDelayMs: number };
  budget: { capUsdPerDay: number };
  discovery: SettingsShape['discovery'];
  apply: SettingsShape['apply'];
  notify: { command: string };
  env: { apiKey: string; model?: string; baseUrl?: string; budgetCap?: number };
}

let cached: Config | null = null;

export function getConfig(): Config {
  if (cached) return cached;

  const envFile = process.env.JFA_ENV_FILE || path.join(ROOT, 'config', '.env');
  const env = { ...parseEnvFile(envFile), ...process.env };

  const settingsPath = process.env.JFA_SETTINGS || path.join(ROOT, 'config', 'settings.yaml');
  const settings = parseYaml(readFileSync(settingsPath, 'utf8')) as SettingsShape;

  cached = {
    root: ROOT,
    kbDir: settings.kb_dir,
    resumeDir: settings.resume_dir,
    resumeEn: settings.resume_en,
    resumePt: settings.resume_pt,
    llm: {
      baseUrl: (env.DEEPSEEK_BASE_URL || settings.llm.base_url).replace(/\/+$/, ''),
      model: env.DEEPSEEK_MODEL || settings.llm.model,
      pricing: settings.llm.pricing_usd_per_1m,
    },
    match: {
      threshold: settings.match.threshold,
      maxJobsPerRun: settings.match.max_jobs_per_run,
    },
    schedule: {
      intervalHours: settings.schedule.interval_hours,
      minDelayMs: settings.schedule.min_delay_ms,
      maxDelayMs: settings.schedule.max_delay_ms,
    },
    budget: {
      capUsdPerDay: Number(env.BUDGET_CAP_USD_PER_DAY ?? settings.budget.cap_usd_per_day),
    },
    discovery: settings.discovery,
    apply: settings.apply,
    notify: settings.notify,
    env: {
      apiKey: env.DEEPSEEK_API_KEY || '',
      model: env.DEEPSEEK_MODEL,
      baseUrl: env.DEEPSEEK_BASE_URL,
      budgetCap: env.BUDGET_CAP_USD_PER_DAY ? Number(env.BUDGET_CAP_USD_PER_DAY) : undefined,
    },
  };

  return cached;
}
