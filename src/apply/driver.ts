// The apply driver: navigate -> detect -> fill (deterministic then model, across
// multi-step forms) -> attach resume -> submit gate. Ports jobfill/content/fill.js's
// two-pass loop to run in Node, with the DOM work delegated to the in-page engine.
import type { BrowserContext, Page, Locator } from 'playwright';
import { install, scan, fill, attachResume } from '../fill/engine.js';
import { adapterFor, CONSENT, isChoiceLike, match } from '../fill/core.js';
import { check, checkSources } from '../llm/validate.js';
import {
  COMPOSE_SYSTEM,
  MAPPING_SCHEMA,
  MAPPING_SYSTEM,
  composeInput,
  mappingInput,
} from '../llm/prompts.js';
import type { LlmClient } from '../llm/client.js';
import {
  KEY_DESCRIPTIONS,
  factsBlock,
  loadProfile,
  pickArchetype,
  resumePath,
  resolve,
} from '../profile/index.js';
import type { FieldDescriptor, FillRow, JobPosting, Posting } from '../types.js';
import type { ScoreResult } from '../match/score.js';
import { evaluateGate } from './submit-gate.js';

const MAX_FIELDS_TO_MODEL = 60;
const MAX_COMPOSE_CALLS = 6;
const MAX_STEPS = 8;

const NEXT_TEXT = /continuar|pr[oó]ximo|avan[çc]ar|\bnext\b|continue|salvar\s*e\s*continuar|save\s*and\s*continue|responder\s*agora|responder\s*perguntas|come[çc]ar|iniciar|\bstart\b/i;
const SUBMIT_TEXT = /enviar|finalizar|concluir|\bsubmit\b|candidatar|aplicar|\bapply\b|\bsend\b/i;

// A phone country-code selector ("BR+55", "DDI", "country code") is pre-set to
// the candidate's country. Do not model-map it to `phone`; leave it alone.
const DIAL_CODE = /^[a-z]{2,3}\s*\+\d{1,3}$|\bddi\b|\bdial\s*code\b|\bcountry\s*code\b|c[oó]digo\s*(de\s*)?pa[ií]s/i;

export interface ApplyOptions {
  dryRun: boolean;
  submit: boolean;
  attachResume: boolean;
}

export interface FillReport {
  adapterId: string;
  lang: 'pt' | 'en';
  rows: FillRow[];
  errors: string[];
  resume: { ok: boolean; reason?: string };
  llm: { state: string; mapped?: number };
  hasAssessment: boolean;
  blocked: boolean;
  loginWall: boolean;
}

export type ApplyResult = 'submitted' | 'deferred' | 'failed' | 'needs_manual' | 'already_applied';

export interface ApplyOutcome {
  result: ApplyResult;
  reason: string | null;
  report: FillReport | null;
}

function detectLanguage(text: string): 'pt' | 'en' {
  const t = text.toLowerCase();
  const pt = (t.match(/\b(nome|sobrenome|vaga|sal[áa]rio|voc[eê]|cargo|empresa|candidat|experi[êe]ncia|requisitos|benef[ií]cios|atividades|responsabilidades)\b/g) || []).length;
  const en = (t.match(/\b(experience|requirements|responsibilities|benefits|apply|company|salary|years|engineering|software)\b/g) || []).length;
  return pt >= en ? 'pt' : 'en';
}

async function bodyText(page: Page): Promise<string> {
  try {
    return await page.locator('body').innerText({ timeout: 3000 });
  } catch {
    return '';
  }
}

// Dismiss Gupy's cookie-consent and newsletter popups so they don't intercept the
// next click. Best-effort; a missed popup is retried on the next step.
async function dismissPopups(page: Page): Promise<void> {
  for (const re of [/n[aã]o,?\s*obrigado/i, /rejeitar/i, /aceitar\s*(todos\s*os\s*)?cookies/i]) {
    const buttons = page.locator('button').filter({ hasText: re });
    for (let i = 0; i < (await buttons.count()); i++) {
      const el = buttons.nth(i);
      if (await el.isVisible()) {
        await el.click().catch(() => {});
        break;
      }
    }
  }
}

async function clickApply(page: Page): Promise<boolean> {
  const candidates = page.locator('button, a').filter({ hasText: /candidat|quero\s*me\s*candidatar|inscrever|apply\s*now|\bapply\b/i });
  const count = await candidates.count();
  for (let i = 0; i < count && i < 5; i++) {
    try {
      const el = candidates.nth(i);
      if (await el.isVisible()) {
        await el.click();
        await page.waitForTimeout(2500);
        return true;
      }
    } catch {
      /* keep looking */
    }
  }
  return false;
}
function postingFrom(job: JobPosting, score: ScoreResult): Posting {
  return {
    company: job.company,
    role_title: job.title,
    seniority: job.seniority_hint,
    location: job.location,
    language: detectLanguage(`${job.title}\n${job.description}`),
    stack: score.stack,
    must_haves: [],
    nice_to_haves: [],
    product_summary: null,
    hiring_context: null,
  };
}

// What a mapping citation may point at: the candidate's FACTS plus the posting
// context that was handed to the model (location/company/role). Both are given,
// not invented, so citing either is legitimate.
function sourcePool(ctx: ModelCtx): string {
  const p = ctx.posting;
  return [
    ctx.facts,
    `Job being applied to — location: ${p.location || 'unknown'}; company: ${p.company || 'unknown'}; role: ${p.role_title || 'unknown'}.`,
  ].join('\n');
}

export async function applyToJob(
  context: BrowserContext,
  job: JobPosting,
  score: ScoreResult,
  client: LlmClient,
  opts: ApplyOptions,
): Promise<ApplyOutcome> {
  const page = await context.newPage();
  // Gupy's duplicate check is a 400 "already_applied_error" on the resume-upload
  // endpoint, not a page message. Catch it so we report the truth, not "failed".
  let alreadyApplied = false;
  const onResponse = (resp: { status: () => number; text: () => Promise<string> }) => {
    if (resp.status() >= 400) {
      resp.text().then((t) => { if (/already_applied/i.test(t)) alreadyApplied = true; }).catch(() => {});
    }
  };
  page.on('response', onResponse as never);
  try {
    const report = await fillPage(page, job, score, client, opts);
    if (report.loginWall) {
      return { result: 'needs_manual', reason: 'login wall — sign in to Gupy via LinkedIn/Google (run "login")', report };
    }
    const decision = evaluateGate(report, { dryRun: opts.dryRun, submit: opts.submit });

    if (!decision.submit) {
      return { result: decision.requiresManual ? 'needs_manual' : 'deferred', reason: decision.reason, report };
    }

    const submitted = await doSubmit(page);
    if (submitted) return { result: 'submitted', reason: null, report };
    if (alreadyApplied) return { result: 'already_applied', reason: 'you already applied to this job', report };
    return { result: 'failed', reason: 'submit did not confirm', report };
  } catch (e) {
    const msg = (e as Error).message || String(e);
    const loginWall = /login|sign ?in|entrar|criar conta|fazer login|conecte-se/i.test(msg);
    return {
      result: loginWall ? 'needs_manual' : 'failed',
      reason: loginWall ? 'login wall — manual login needed' : msg,
      report: null,
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function fillPage(page: Page, job: JobPosting, score: ScoreResult, client: LlmClient, opts: ApplyOptions): Promise<FillReport> {
  await page.goto(job.apply_url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(1500);

  if (job.source === 'gupy') {
    await clickApply(page);
    await page.waitForTimeout(1500);
  }

  const report: FillReport = {
    adapterId: 'generic',
    lang: detectLanguage(`${job.title}\n${job.description}`),
    rows: [],
    errors: [],
    resume: { ok: false },
    llm: { state: 'idle' },
    hasAssessment: false,
    blocked: false,
    loginWall: false,
  };

  await install(page);
  await dismissPopups(page);

  const profile = loadProfile();
  const kb = profile.kb;
  const values = resolve(kb, report.lang);
  const facts = factsBlock(kb, report.lang);
  const posting = postingFrom(job, score);
  const ctx: ModelCtx = { client, profile, values, facts, posting, lang: report.lang };

  const headings = await page.locator('h1, h2, h3, h4, button, [role="heading"], strong, b').allInnerTexts().catch(() => []);
  report.hasAssessment = /teste\b|assessment|avalia[çc][ãa]o|desafio\s*t[ée]cnico|prova\s*(online|t[ée]cnica)|gravar\s*v[ií]deo|video\s*(introdu|apresenta)/i.test(headings.join(' '));

  const seenUids = new Set<string>();
  let resumeAttached = false;

  for (let step = 0; step < MAX_STEPS; step++) {
    const scanned = await scan(page);
    report.adapterId = scanned.adapterId || report.adapterId;
    const adapter = adapterFor(scanned.adapterId);

    // A password field means Gupy is asking the candidate to sign in before the
    // application form itself appears. Stop — that is not ours to fill.
    if (scanned.fields.some((f) => f.inputType === 'password' || /^(senha|password|senha\s*de\s*acesso)\s*$/i.test(f.label))) {
      report.loginWall = true;
      report.errors.push('login wall — Gupy asks for email + password to sign in');
      break;
    }

    if (!scanned.fields.length) {
      // Gupy greets a signed-in candidate with a "vamos continuar sua candidatura?"
      // welcome screen: a Continuar button and no fields. Click through it.
      const cont = await firstButton(page, NEXT_TEXT);
      if (cont && (await cont.isEnabled().catch(() => false))) {
        await cont.click();
        await page.waitForTimeout(1500);
        continue;
      }
      break;
    }

    const newFields = scanned.fields.filter((f) => !seenUids.has(f.uid));
    if (step > 0 && newFields.length === 0) {
      report.errors.push('form did not advance past this step');
      break;
    }
    scanned.fields.forEach((f) => seenUids.add(f.uid));

    if (opts.attachResume && !resumeAttached && scanned.fields.some((f) => f.kind === 'file')) {
      report.resume = await attachResumeFor(page, report.lang);
      resumeAttached = true;
    }

    const unresolved = await deterministicPass(page, scanned.fields, values, adapter, report);
    if (unresolved.length) await modelPass(page, unresolved, ctx, report);

    const action = await advance(page);
    if (action === 'next') await dismissPopups(page);
    if (action === 'submit' || action === 'none') break;
    if (action === 'blocked') {
      report.blocked = true;
      report.errors.push('the form blocked advancing — a required field is unfilled');
      break;
    }
    await page.waitForTimeout(1200);
  }

  // Reflect the resume attachment on the file rows so the gate sees the truth.
  for (const r of report.rows) {
    if (r.kind !== 'file') continue;
    if (report.resume.ok) {
      r.status = 'filled';
      r.detail = 'resume attached';
    } else {
      r.status = 'failed';
      r.detail = report.resume.reason || 'resume not attached';
    }
  }

  return report;
}

async function deterministicPass(
  page: Page,
  fields: FieldDescriptor[],
  values: Record<string, string | null>,
  adapter: ReturnType<typeof adapterFor>,
  report: FillReport,
): Promise<FieldDescriptor[]> {
  const unresolved: FieldDescriptor[] = [];

  for (const field of fields) {
    if (field.kind === 'file') {
      report.rows.push(row(field, 'skipped', 'file input — resume attached separately'));
      continue;
    }

    if (DIAL_CODE.test(field.label)) {
      report.rows.push(row(field, 'skipped', 'country dial code — already set to Brazil (+55)'));
      continue;
    }

    const consent = isChoiceLike(field.kind) && CONSENT.test(field.label);
    if (consent) {
      report.rows.push(row(field, 'blank', 'your decision — not answered', { consent: true }));
      continue;
    }

    let key = adapter.direct[field.name] || adapter.direct[field.uid] || null;
    let source: FillRow['source'] = key ? 'adapter' : null;
    if (key && adapter.isOpaqueId(field.uid)) {
      key = null;
      source = null;
    }
    if (!key) {
      const m = match(field.label);
      if (m) {
        key = m.key;
        source = 'label';
      }
    }

    const value = key ? values[key] : null;
    if (!key || value == null || value === '') {
      report.rows.push(row(field, 'blank', key ? `nothing in the KB for "${key}"` : 'not recognised', { key }));
      unresolved.push(field);
      continue;
    }

    const result = await fill(page, field.index, value);
    const status = !result.ok || !result.verified ? 'failed' : 'filled';
    report.rows.push(
      row(field, status, result.note || (source === 'adapter' ? 'known field id' : 'label match'), { key, value, source }),
    );
    if (!result.ok) unresolved.push(field);
  }

  return unresolved;
}

interface ModelCtx {
  client: LlmClient;
  profile: ReturnType<typeof loadProfile>;
  values: Record<string, string | null>;
  facts: string;
  posting: Posting;
  lang: 'pt' | 'en';
}

const mappingCache = new Map<string, { mappings: any[] }>();

async function modelPass(page: Page, unresolved: FieldDescriptor[], ctx: ModelCtx, report: FillReport): Promise<void> {
  report.llm = { state: 'running', mapped: 0 };

  try {
    const candidates = unresolved.slice(0, MAX_FIELDS_TO_MODEL);
    const mappings = await getMappings(page, candidates, ctx);

    const byUid = new Map(candidates.map((f) => [f.uid, f]));
    let composed = 0;

    for (const m of mappings) {
      const field = byUid.get(m.field_id);
      if (!field) continue;

      if (m.kind === 'none') {
        updateRow(report, field, { status: 'blank', detail: m.reason || 'nothing answers this' });
        continue;
      }

      const unsupported = checkSources(m.sources, sourcePool(ctx));
      if (!m.sources?.length || unsupported.length) {
        updateRow(report, field, {
          status: 'blank',
          detail: `refused — ${!m.sources?.length ? 'cited no source' : `cited something not in the KB: "${unsupported[0].slice(0, 60)}"`}`,
        });
        continue;
      }

      if (m.kind === 'free_text') {
        if (composed >= MAX_COMPOSE_CALLS) {
          updateRow(report, field, { status: 'blank', detail: 'open question — write this one yourself (limit reached)' });
          continue;
        }
        composed++;
        await composeInto(page, field, ctx, m, report);
        continue;
      }

      const value = m.option || (m.kind === 'stored' ? ctx.values[m.kb_key] : m.value);
      if (value == null || value === '') {
        updateRow(report, field, { status: 'blank', detail: `the model chose "${m.kb_key || 'a derived value'}" but there was nothing to write` });
        continue;
      }

      const flags = m.kind === 'derived' ? check(String(value), { kb: ctx.profile.kb, posting: ctx.posting, base: m.sources.join(' ') }) : [];
      if (flags.length) {
        updateRow(report, field, { status: 'blank', detail: `refused — derived value contained an unsupported claim: ${flags[0].term}` });
        continue;
      }

      const result = await fill(page, field.index, value);
      const status = !result.ok || !result.verified ? 'failed' : 'review';
      updateRow(report, field, { status, detail: result.note || (m.kind === 'stored' ? `model matched to ${m.kb_key}` : 'derived from KB'), key: m.kb_key, value, source: 'model' });
    }
    report.llm = { state: 'done', mapped: mappings.length };
  } catch (e) {
    report.llm = { state: 'error', mapped: 0 };
    report.errors.push(String((e as Error).message || e));
  }
}

async function getMappings(page: Page, fields: FieldDescriptor[], ctx: ModelCtx): Promise<any[]> {
  const cacheKey = formKey(page, fields, ctx.profile.kb.meta?.version);
  const cached = mappingCache.get(cacheKey);
  if (cached?.mappings) return cached.mappings;

  const res = (await ctx.client.call({
    task: 'mapping',
    system: MAPPING_SYSTEM,
    input: mappingInput({
      fields: fields.map(({ uid, label, kind, options, required }) => ({ uid, label, kind, options, required })),
      keyDescriptions: KEY_DESCRIPTIONS,
      facts: ctx.facts,
      posting: ctx.posting,
      lang: ctx.lang,
    }),
    schema: MAPPING_SCHEMA,
    temperature: 0,
    maxTokens: 4000,
  })) as { mappings?: any[] };

  const mappings = res.mappings || [];
  mappingCache.set(cacheKey, { mappings });
  return mappings;
}

function formKey(page: Page, fields: FieldDescriptor[], kbVersion: unknown): string {
  const host = new URL(page.url()).hostname;
  const names = fields.map((f) => f.uid).sort().join('|');
  let hash = 0;
  for (let i = 0; i < names.length; i++) hash = (hash * 31 + names.charCodeAt(i)) | 0;
  return `map:${host}:${kbVersion ?? '0'}:${hash}`;
}

async function composeInto(page: Page, field: FieldDescriptor, ctx: ModelCtx, m: any, report: FillReport): Promise<void> {
  const arche = pickArchetype(field.label, ctx.lang, ctx.profile.archetypes);
  const maxChars = field.maxLength || 1200;
  const text = (await ctx.client.call({
    task: 'compose',
    system: COMPOSE_SYSTEM,
    input: composeInput({ question: field.label, posting: ctx.posting, facts: ctx.facts, base: arche?.text, lang: ctx.lang, maxChars }),
    temperature: 0.3,
    maxTokens: 1200,
  })) as string;

  const answer = String(text).trim().slice(0, maxChars);
  const flags = check(answer, { kb: ctx.profile.kb, posting: ctx.posting, base: arche?.text });
  const result = await fill(page, field.index, answer);
  const status = !result.ok || !result.verified ? 'failed' : 'review';
  updateRow(report, field, {
    status,
    detail: (arche ? `written from your "${arche.id}" answer` : 'written from KB') + (flags.length ? ` — ⚠ ${flags.map((f) => f.term).join(', ')}` : ''),
    key: 'free_text',
    value: answer,
    source: 'model',
  });
}

function row(field: FieldDescriptor, status: FillRow['status'], detail?: string, extra: Partial<FillRow> = {}): FillRow {
  return {
    index: field.index,
    uid: field.uid,
    label: field.label,
    kind: field.kind,
    required: field.required,
    status,
    detail,
    ...extra,
  };
}

// Patch the existing row for this field (the deterministic pass already pushed a
// 'blank' row for it) rather than adding a duplicate.
function updateRow(report: FillReport, field: FieldDescriptor, patch: Partial<FillRow>): void {
  for (let i = report.rows.length - 1; i >= 0; i--) {
    if (report.rows[i].uid === field.uid) {
      Object.assign(report.rows[i], patch);
      return;
    }
  }
  report.rows.push(row(field, patch.status ?? 'blank', patch.detail, patch));
}

// Find the primary forward action: a "next" button (click it) or a "submit"
// button (report it, don't click). Returns 'next' | 'submit' | 'blocked' | 'none'.
async function advance(page: Page): Promise<'next' | 'submit' | 'blocked' | 'none'> {
  const next = await firstButton(page, NEXT_TEXT);
  if (next) {
    if (!(await next.isEnabled().catch(() => false))) return 'blocked';
    await next.click({ force: true });
    await confirmModal(page);
    return 'next';
  }
  const submit = await firstButton(page, SUBMIT_TEXT);
  if (submit) {
    if (!(await submit.isEnabled().catch(() => false))) return 'blocked';
    return 'submit';
  }
  return 'none';
}

// After "Salvar e continuar" on Gupy's company-questions step, a confirm dialog
// ("as respostas não poderão ser editadas") overlays the form. Accept it.
async function confirmModal(page: Page): Promise<void> {
  await page.waitForTimeout(800);
  const modal = page.locator('[data-state="open"], [role="dialog"]');
  const confirm = modal.locator('button').filter({ hasText: /^sim$|confirmar|salvar|continuar|entendi|^ok$|aceitar/i });
  for (let i = 0; i < (await confirm.count()); i++) {
    const el = confirm.nth(i);
    if ((await el.isVisible()) && !(await el.isDisabled().catch(() => true))) {
      await el.click().catch(() => {});
      break;
    }
  }
}

async function firstButton(page: Page, re: RegExp): Promise<Locator | null> {
  for (const loc of scopedButtons(page)) {
    const n = await loc.count();
    for (let i = 0; i < n; i++) {
      const el = loc.nth(i);
      try {
        if (re.test(await buttonText(el)) && (await el.isVisible())) return el;
      } catch {
        /* skip unreadable button */
      }
    }
  }
  return null;
}

// The application form's buttons live inside a <form>/dialog; the job page keeps
// its own "Apply" button outside it. Search scoped first, then the whole page.
const FORM_SCOPE = 'form, #quick-apply-form, [role="dialog"]';
function scopedButtons(page: Page): Locator[] {
  return [
    page.locator(FORM_SCOPE).locator('button, input[type="submit"]'),
    page.locator('button, input[type="submit"]'),
  ];
}
async function buttonText(el: Locator): Promise<string> {
  return (await el.innerText().catch(() => '')) || (await el.getAttribute('value').catch(() => '')) || '';
}

async function attachResumeFor(page: Page, lang: 'pt' | 'en'): Promise<{ ok: boolean; reason?: string }> {
  try {
    const { readFileSync } = await import('node:fs');
    const filePath = resumePath(lang);
    const bytes = readFileSync(filePath);
    const base64 = bytes.toString('base64');
    const filename = lang === 'pt' ? 'Gabriel Chaves - curriculo.pdf' : 'Gabriel Chaves - resume.pdf';
    return attachResume(page, base64, filename);
  } catch (e) {
    return { ok: false, reason: String((e as Error).message || e) };
  }
}

async function doSubmit(page: Page): Promise<boolean> {
  const submit = await firstButton(page, SUBMIT_TEXT);
  if (!submit) return false;
  if (!(await submit.isEnabled().catch(() => false))) return false;
  await submit.click({ force: true });
  await page.waitForTimeout(4000);
  return await confirmSuccess(page);
}

async function confirmSuccess(page: Page): Promise<boolean> {
  const text = await bodyText(page);
  return /obrigado|sucesso|candidatura\s*enviada|candidatura\s*recebida|recebemos|thank\s*you|success|application\s*(submitted|received)|enviada\s*com\s*sucesso/i.test(text);
}
