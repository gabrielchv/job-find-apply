// Pure, deterministic matchers + adapter metadata (ported from jobfill/lib/matchers.js
// and jobfill/lib/adapters.js). This copy runs in Node; the page-side engine
// (browser-engine.js) carries an identical inline copy because page.evaluate
// cannot import module scope.

export const norm = (s: unknown): string =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const clean = (s: unknown): string => String(s ?? '').replace(/\s+/g, ' ').trim();

// Ordered — first match wins, so specific goes before general. The third element
// is an EXCLUSION: a label matching it is never this key.
export const RULES: [string, RegExp, RegExp?][] = [
  ['last_name', /sobrenome|last\s*name|surname|família/i],
  ['preferred_name', /nome\s*(social|de\s*prefer)|preferred\s*name|nickname/i],
  ['full_name', /nome\s*completo|full\s*name|seu\s*nome/i],
  ['first_name', /primeiro\s*nome|first\s*name|given\s*name|^nome\b|\bnome\s*\*?$/i],

  ['email', /e-?mail/i],
  ['phone', /telefone|celular|phone|mobile|whatsapp|contato\s*com\s*ddd/i],

  ['linkedin', /linked\s*-?in/i],
  ['github', /git\s*hub/i],
  ['portfolio', /portf[oó]lio|website|site\s*pessoal|personal\s*site/i],

  ['cpf', /\bcpf\b/i],
  ['rg', /\brg\b|registro\s*geral|identidade/i],
  ['date_of_birth', /data\s*de\s*nascimento|nascimento|birth\s*date|date\s*of\s*birth/i],

  ['cep', /\bcep\b|postal\s*code|\bzip\b/i],
  ['street', /endere[çc]o|logradouro|\brua\b|street\s*address|address\s*line/i],
  ['neighborhood', /\bbairro\b|neighbo(u)?rhood/i],
  ['city', /\bcidade\b|\bcity\b|\blocalidade\b|munic[íi]pio/i],
  ['state', /\bestado\b|\buf\b|\bprovince\b|^state\b/i],
  ['country', /\bpa[ií]s\b|\bcountry\b|nacionalidade/i],

  ['pcd', /pessoa\s*com\s*defici|\bpcd\b|disabilit/i],
  ['racial_declaration', /autodeclara|ra[çc]a|cor\/ra[çc]a|ethnicit|racial/i],
  ['pronouns', /pronome|pronoun/i],
  ['gender', /g[êe]nero|\bsexo\b|gender/i],
  ['military_service', /servi[çc]o\s*militar|situa[çc][ãa]o\s*militar|reservista|alistamento|military\s*service/i],
  ['drivers_license', /\bcnh\b|carteira\s*de\s*habilita|driver'?s?\s*licen[sc]e/i],

  ['current_company', /empresa\s*(atual|\/|ou)|current\s*(employer|company)|última\s*empresa/i],
  ['current_title', /cargo\s*(atual|\/|ou)|current\s*(title|role|position)|último\s*cargo/i],
  [
    'years_of_experience',
    /anos\s*de\s*experi|years\s*of\s*experience/i,
    /experi[êe]ncia\s+(\S+\s+){0,4}?(com|em|na|no)\s+\S|experience\s+(\S+\s+){0,4}?(with|in|using)\s+\S/i,
  ],

  ['salary_expectation', /pretens[ãa]o\s*salarial|expectativa\s*salarial|salary\s*(as\s*employee|expectation)|desired\s*salary|compensation\s*expectation|sal[áa]rio\s*(desejado|pretendido)/i],
  [
    'availability',
    /disponibilidade\s*(para|de)?\s*(in[ií]cio)?|when\s*can\s*you\s*start|start\s*date|availability/i,
    /h[íi]brido|hybrid|presencial|on-?site|viajar|travel|mudan[çc]a|relocat/i,
  ],
  ['notice_period', /aviso\s*pr[eé]vio|notice\s*period/i],

  ['willing_to_relocate', /mudan[çc]a|relocat/i],
  ['requires_sponsorship', /visto|sponsorship|work\s*permit|autoriza[çc][ãa]o\s*de\s*trabalho/i],
  ['authorized_to_work', /autorizado\s*a\s*trabalhar|legally\s*authorized|eligible\s*to\s*work/i],
  ['previously_worked_here', /j[aá]\s*trabalhou|previously\s*worked|former\s*employee/i],
  ['how_did_you_hear', /como\s*(voc[êe]\s*)?(soube|descobriu|conheceu)|onde\s*voc[êe]\s*descobriu|how\s*did\s*you\s*hear|source/i],

  ['university', /institui[çc][ãa]o|universidade|faculdade|\bschool\b|universit|\bcollege\b/i],
  ['degree', /forma[çc][ãa]o|\bcurso\b|\bdegree\b|\bmajor\b|qualification/i],
  ['graduation_year', /ano\s*de\s*conclus|graduation\s*(year|date)/i],
  ['highest_education', /escolaridade|n[ií]vel\s*de\s*ensino|highest\s*(level\s*of\s*)?education/i],
];

export function match(label: string): { key: string; label: string } | null {
  const text = clean(label);
  if (!text) return null;
  for (const [key, pattern, exclusion] of RULES) {
    if (!pattern.test(text)) continue;
    if (exclusion && exclusion.test(text)) return null;
    return { key, label: text };
  }
  return null;
}

export function scoreOption(optionText: string, wanted: string): number {
  const label = norm(optionText);
  const want = norm(wanted);
  if (!label || !want) return 0;
  if (label === want) return 3;
  if (label.startsWith(want) || want.startsWith(label)) return 2;
  if (label.includes(want) || want.includes(label)) return 1;
  let i = 0;
  while (i < label.length && i < want.length && label[i] === want[i]) i++;
  if (i >= 4 && i / Math.min(label.length, want.length) >= 0.7) return 1;
  return 0;
}

export function bestOption(options: string[], wanted: string): { index: number; text: string; score: number } | null {
  let best: { index: number; text: string; score: number } | null = null;
  options.forEach((text, index) => {
    const score = scoreOption(text, wanted);
    if (score && (!best || score > best.score)) best = { index, text, score };
  });
  return best;
}

export interface Adapter {
  id: string;
  direct: Record<string, string>;
  multiStep: boolean;
  isOpaqueId: (uid: string) => boolean;
}

const GENERIC: Adapter = {
  id: 'generic',
  direct: {},
  multiStep: false,
  isOpaqueId: () => false,
};

export const ADAPTERS: Record<string, Adapter> = {
  greenhouse: {
    ...GENERIC,
    id: 'greenhouse',
    direct: {
      first_name: 'first_name',
      last_name: 'last_name',
      preferred_name: 'preferred_name',
      email: 'email',
      phone: 'phone',
      'candidate-location': 'location_line',
      country: 'country',
    },
    isOpaqueId: (uid) => /^question_\d+/.test(uid || ''),
  },
  gupy: {
    ...GENERIC,
    id: 'gupy',
    direct: { cpf: 'cpf', email: 'email', name: 'full_name' },
    multiStep: true,
  },
  inhire: { ...GENERIC, id: 'inhire', multiStep: true },
  lever: { ...GENERIC, id: 'lever' },
  ashby: { ...GENERIC, id: 'ashby' },
  generic: GENERIC,
};

export const adapterFor = (id: string): Adapter => ADAPTERS[id] || GENERIC;

// Decisions, not facts. The model is told to refuse these; filtering before the
// call is the cheaper half of the same rule.
export const CONSENT =
  /consent|consinto|autoriz|concordo|aceito|termos|privacidade|privacy|terms|lgpd|gdpr|newsletter|receber\s*(e-?mails|comunica)|compartilhamento\s*de\s*dados|tratamento\s*(de|dos)\s*dados|data\s*shar/i;

export const isChoiceLike = (kind: string): boolean => kind === 'boolean' || kind === 'choice' || kind === 'choice-aria';
