// Knowledge-base loader + resolver (ported from jobfill/lib/kb.js + the
// factsBlock from prompts.js). The KB in /Documents/jobsearch/kb stays the single
// source of truth; this module only reads it, it never duplicates it.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { getConfig } from '../config.js';
import type { ResolvedValues } from '../types.js';

export interface Profile {
  kb: Record<string, any>;
  archetypes: { archetypes: Archetype[] };
}

export interface Archetype {
  id: string;
  match_en?: string[];
  match_pt?: string[];
  en?: string;
  pt?: string;
  numeric_brl?: number;
  numeric_usd?: number;
}

let cached: Profile | null = null;

export function loadProfile(): Profile {
  if (cached) return cached;
  const cfg = getConfig();
  const kb = parseYaml(readFileSync(path.join(cfg.kbDir, 'kb.yaml'), 'utf8')) as Record<string, any>;

  const secretsPath = path.join(cfg.kbDir, 'secrets.yaml');
  if (existsSync(secretsPath)) {
    const secrets = parseYaml(readFileSync(secretsPath, 'utf8')) as { sensitive?: Record<string, string> };
    kb.sensitive = secrets.sensitive || {};
  }

  const archetypes = parseYaml(readFileSync(path.join(cfg.kbDir, 'archetypes.yaml'), 'utf8')) as {
    archetypes: Archetype[];
  };

  cached = { kb, archetypes };
  return cached;
}

/** Flatten the KB into the flat key -> value map everything else reasons about. */
export function resolve(kb: Record<string, any>, lang: 'pt' | 'en'): ResolvedValues {
  const id = kb.identity;
  const a = kb.address;
  const f = kb.form_answers;
  const s = kb.sensitive || {};
  const [first, ...rest] = id.full_name.split(' ');
  const comp = kb.compensation;

  return {
    first_name: first,
    last_name: rest.join(' '),
    full_name: id.full_name,
    preferred_name: first,
    email: id.email,
    phone: id.phone,
    phone_e164: id.phone_e164,
    date_of_birth: id.date_of_birth,

    linkedin: id.links.linkedin,
    github: id.links.github,
    portfolio: id.links.portfolio,
    website: id.links.portfolio,

    city: a.city,
    state: a.state,
    state_full: a.state_full,
    country: lang === 'pt' ? 'Brasil' : a.country,
    cep: a.cep,
    postal_code: a.cep,
    street: a.street,
    neighborhood: a.neighborhood,
    location_line: `${a.city}, ${a.state}`,
    full_address: `${a.street}, ${a.neighborhood}, ${a.city} - ${a.state}, ${a.cep}`,

    // Never sent to a model. Filled only through a deterministic key match.
    cpf: s.cpf ?? null,
    rg: s.rg ?? null,

    pcd: lang === 'pt' ? kb.br_declarations.pcd_label_pt : kb.br_declarations.pcd ? 'Yes' : 'No',
    racial_declaration: kb.br_declarations.racial_self_declaration_pt,
    pronouns: lang === 'pt' ? f.pronouns_pt : f.pronouns_en,
    gender: lang === 'pt' ? kb.br_declarations.gender_pt : kb.br_declarations.gender,
    gender_identity: lang === 'pt' ? kb.br_declarations.gender_identity_pt : kb.br_declarations.gender_identity_en,
    military_service: lang === 'pt' ? kb.br_declarations.military_service_pt : kb.br_declarations.military_service_en,

    current_company: lang === 'pt' ? f.current_company_pt : f.current_company_en,
    current_title: lang === 'pt' ? f.current_title_pt : f.current_title_en,
    years_of_experience: String(f.years_of_experience),
    highest_education: f.highest_education_completed,
    university: kb.education[0].institution_short,
    degree: lang === 'pt' ? kb.education[0].degree_true_pt : kb.education[0].degree_true_en,
    graduation_year: String(kb.education[0].end_expected).slice(0, 4),

    salary_expectation: lang === 'pt' ? String(comp.brl.target) : String(comp.usd.target),
    salary_expectation_text: lang === 'pt' ? comp.phrasing_pt : comp.phrasing_en,

    availability: lang === 'pt' ? kb.work_eligibility.availability_pt : 'Immediate',
    notice_period: '0',
    willing_to_relocate: kb.work_eligibility.relocation ? 'Yes' : 'No',
    requires_sponsorship: f.requires_visa_sponsorship ? 'Yes' : 'No',
    authorized_to_work: f.authorized_br ? 'Yes' : 'No',
    drivers_license: f.has_drivers_license == null ? null : lang === 'pt' ? 'Sim' : 'Yes',
    previously_worked_here: f.previously_worked_here ? 'Yes' : 'No',
    how_did_you_hear: f.how_did_you_hear,

    yes: lang === 'pt' ? 'Sim' : 'Yes',
    no: lang === 'pt' ? 'Não' : 'No',
  };
}

/** Flat, readable fact block: everything the model may draw on, nothing else.
 * CPF/RG never appear here. */
export function factsBlock(kb: Record<string, any>, lang: 'pt' | 'en'): string {
  const L = (en: string, pt: string) => (lang === 'pt' ? pt : en);
  const lines: string[] = [];

  lines.push(`Name: ${kb.identity.full_name}`);
  lines.push(`Contact: ${kb.identity.email}, ${kb.identity.phone}. Lives in ${kb.address.city}, ${kb.address.state}, ${kb.address.country}.`);
  lines.push(`Links: LinkedIn ${kb.identity.links.linkedin}, GitHub ${kb.identity.links.github}, portfolio ${kb.identity.links.portfolio}.`);
  lines.push(`Target roles: AI Engineer / AI Application Engineer / Software Engineer (target level trainee to pleno), and also IT support roles — technical support, help desk, service desk, support analyst, IT technician. Needs a job now; minimum acceptable salary R$ 2.500/month.`);
  lines.push(`Education: ${L(kb.education[0].degree_true_en, kb.education[0].degree_true_pt)}, ${kb.education[0].institution_short}, started ${kb.education[0].start}, IN PROGRESS, expected ${kb.education[0].end_expected}. Highest level COMPLETED: ${kb.form_answers.highest_education_completed}.`);
  lines.push(`Languages: ${kb.languages.map((x: any) => `${L(x.name_en, x.name_pt)} (${L(x.level_en, x.level_pt)})`).join(', ')}.`);
  lines.push(`Work eligibility: Brazilian citizen, no visa needed, will NOT relocate or sponsor. Work model — a standing, already-made decision: for roles located in São Paulo (the city or the state of São Paulo), the candidate ACCEPTS remote, hybrid AND on-site. For any role located anywhere else (Brazil or abroad): remote only. Availability ${L('immediate', kb.work_eligibility.availability_pt)}, no notice period.`);

  lines.push('\nExperience (dates are what any duration must be computed from):');
  for (const job of kb.experience) {
    const end = job.end || (lang === 'pt' ? 'atual' : 'present');
    lines.push(`- ${L(job.title_en, job.title_pt)}, ${L(job.company_en, job.company_pt)} (${job.start} to ${end}${job.location ? `, ${job.location}` : ''})`);
    for (const b of L(job.bullets_en, job.bullets_pt) || []) lines.push(`    * ${b}`);
  }

  lines.push('\nProjects:');
  for (const p of kb.projects) {
    lines.push(`- ${p.name || L(p.name_en, p.name_pt)}${p.url ? ` (${p.url})` : ''}`);
    for (const b of L(p.bullets_en, p.bullets_pt) || []) lines.push(`    * ${b}`);
  }

  const s = kb.skills;
  lines.push('\nDemonstrable skills (backed by the work above):');
  lines.push(`- LLM engineering: ${s.llm_engineering.join(', ')}`);
  lines.push(`- Models and APIs: ${s.models_apis.join(', ')}`);
  lines.push(`- Web: ${s.web.join(', ')} | Mobile: ${s.mobile.join(', ')}`);
  lines.push(`- Programming languages: ${s.languages_prog.join(', ')} | Data: ${s.data.join(', ')}`);
  lines.push(`- Cloud/DevOps: ${s.cloud_devops.join(', ')} | Testing: ${s.testing.join(', ')}`);
  lines.push(`- Practices: ${s.practices.join(', ')}`);
  lines.push(`\nCOURSEWORK ONLY — studied, never shipped. Must not be presented as experience: ${s.ml_foundations.items.join(', ')} (${kb.courses.issuer}). Completed the ${kb.courses.path.render_en}; the certification exam has NOT been taken.`);
  lines.push(`Holds NO professional certifications.`);
  lines.push(`\nCompensation expectation: ${L(kb.compensation.phrasing_en, kb.compensation.phrasing_pt)} For a Brazilian CLT contract the minimum acceptable salary is R$ 2.500/month and the preferred range is R$ 4.000 to R$ 8.000/month, chosen to fit the role's seniority (junior ≈ R$ 4.000-5.000, pleno ≈ R$ 5.500-7.000, senior ≈ R$ 7.000-8.000).`);
  lines.push(`Demographics for Brazilian forms: PCD ${kb.br_declarations.pcd ? 'yes' : 'no'}; colour/race self-declaration ${kb.br_declarations.racial_self_declaration_pt}; gender ${L(kb.br_declarations.gender, kb.br_declarations.gender_pt)}; military service ${L(kb.br_declarations.military_service_en, kb.br_declarations.military_service_pt)}; driving licence ${kb.form_answers.has_drivers_license ? 'yes' : 'no'}.`);

  return lines.join('\n');
}

/** A short profile summary for the match-scoring prompt (cheaper than the full
 * fact block). */
export function profileSummary(kb: Record<string, any>, lang: 'pt' | 'en'): string {
  const L = (en: string, pt: string) => (lang === 'pt' ? pt : en);
  const roles = kb.experience.map((j: any) => L(j.title_en, j.title_pt)).join('; ');
  const skills = [
    ...kb.skills.llm_engineering,
    ...kb.skills.web,
    ...kb.skills.languages_prog,
    ...kb.skills.cloud_devops,
  ].join(', ');
  return [
    `Name: ${kb.identity.full_name}.`,
    `Target: AI Engineer / AI Application Engineer / Software Engineer (trainee to pleno), and IT support / help desk / service desk roles. Minimum salary R$ 2.500/month.`,
    `Experience: ${roles}.`,
    `Education: ${L(kb.education[0].degree_true_en, kb.education[0].degree_true_pt)} (IFSP), expected Dec 2026.`,
    `Skills: ${skills}.`,
    `Eligibility: Brazilian citizen, remote-only abroad, no relocation, immediate availability.`,
  ].join(' ');
}

/** Vocabulary handed to the mapping prompt. */
export const KEY_DESCRIPTIONS: Record<string, string> = {
  first_name: 'given name only',
  last_name: 'family name only',
  full_name: 'complete name',
  preferred_name: 'nickname or preferred form of address',
  email: 'email address',
  phone: 'phone number with area code',
  linkedin: 'LinkedIn profile URL',
  github: 'GitHub profile URL',
  portfolio: 'personal website / portfolio URL',
  cpf: 'Brazilian taxpayer id (CPF)',
  rg: 'Brazilian identity document number (RG)',
  date_of_birth: 'date of birth',
  cep: 'Brazilian postal code',
  street: 'street address',
  neighborhood: 'neighbourhood / bairro',
  city: 'city of residence',
  state: 'state or province (UF)',
  country: 'country of residence',
  location_line: 'city and state together, e.g. "Cubatão, SP"',
  pcd: 'whether the candidate is a person with a disability',
  racial_declaration: 'racial/colour self-declaration (Brazilian forms)',
  pronouns: 'preferred pronouns',
  gender: 'gender',
  military_service: 'Brazilian military service status',
  drivers_license: 'whether the candidate holds a driving licence (CNH)',
  current_company: 'current or most recent employer',
  current_title: 'current or most recent job title',
  years_of_experience: 'total years of professional experience',
  highest_education: 'highest education level COMPLETED (the degree is still in progress)',
  university: 'name of the educational institution',
  degree: 'name of the degree/course being studied',
  graduation_year: 'year of graduation (expected)',
  salary_expectation: 'expected salary as a bare number',
  salary_expectation_text: 'expected salary as a sentence, when the field takes prose',
  availability: 'when the candidate can start',
  notice_period: 'notice period in days',
  willing_to_relocate: 'willingness to relocate (no)',
  requires_sponsorship: 'whether visa sponsorship would be required',
  authorized_to_work: 'authorisation to work in the country of the role',
  previously_worked_here: 'whether the candidate previously worked at this company',
  how_did_you_hear: 'where the candidate found the vacancy',
  yes: "a plain affirmative in the form's language",
  no: "a plain negative in the form's language",
};

/** Which pre-written answer is this question a variant of? */
export function pickArchetype(question: string, lang: string, bank: { archetypes: Archetype[] }): { id: string; text?: string; numeric?: number | null } | null {
  const q = (question || '').toLowerCase();
  if (!q) return null;
  for (const a of bank?.archetypes || []) {
    const triggers = [...(a.match_en || []), ...(a.match_pt || [])];
    if (triggers.some((t) => q.includes(t.toLowerCase().replace(/\{\{\w+\}\}/g, '').trim()))) {
      return { id: a.id, text: a[lang as 'pt' | 'en'] || a.en, numeric: a.numeric_brl ?? a.numeric_usd ?? null };
    }
  }
  return null;
}

export function resumePath(lang: 'pt' | 'en'): string {
  const cfg = getConfig();
  const file = lang === 'pt' ? cfg.resumePt : cfg.resumeEn;
  return path.join(cfg.resumeDir, file);
}
