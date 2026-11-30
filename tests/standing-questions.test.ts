// Standing personal / compliance questions.
//
// These are asked on nearly every Brazilian posting and they block the form at submit
// when unanswered. The facts live in the KB, so the only failure mode is a matcher that
// does not recognise the wording — which is exactly what was happening: two patterns
// pinned a grammatical form the forms never use, and two question types had no matcher
// at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { match } from '../src/fill/core.js';
import { factsBlock, loadProfile, resolve } from '../src/profile/index.js';

const values = resolve(loadProfile().kb, 'pt') as Record<string, unknown>;

/** The key a question resolves to, and the value the KB yields for it. */
function answer(question: string): { key: string | null; value: unknown } {
  const key = match(question)?.key ?? null;
  return { key, value: key ? values[key] : undefined };
}

test('"funções públicas" (plural) maps to the public-agent declaration', () => {
  // The old pattern required the singular "função pública", so the most common
  // phrasing matched nothing and the required question was left blank.
  const a = answer(
    'Você exerce ou exerceu, nos últimos cinco anos, independente da forma de vínculo, funções públicas?',
  );
  assert.equal(a.key, 'public_agent_last_5y');
  assert.equal(a.value, 'Não');
});

test('the singular form still maps', () => {
  assert.equal(answer('Exerceu função pública nos últimos 5 anos?').key, 'public_agent_last_5y');
});

test('"Pessoa Politicamente Expostos" (masculine) maps to the PEP declaration', () => {
  // Forms write the masculine; the old pattern pinned the feminine "exposta".
  const a = answer('Possuo familiares e/ou parentes que são Pessoa Politicamente Expostos');
  assert.equal(a.key, 'publicly_exposed_person');
  assert.equal(a.value, 'Não');
});

test('the home-office structure question is answered from the KB', () => {
  const a = answer(
    'Possui estrutura (equipamento próprio - desktop/notebook, internet com qualidade e ambiente adequado para trabalhar em casa) para possível atuação Home Office?',
  );
  assert.equal(a.key, 'home_office_setup');
  assert.equal(a.value, 'Sim');
});

test('shift availability is a separate fact from the start date', () => {
  const schedule = answer('Qual sua disponibilidade de horário');
  assert.equal(schedule.key, 'full_time_schedule');
  assert.equal(schedule.value, 'Sim');

  // "Disponibilidade imediata" is a start date, not a shift — it must not collapse into
  // the same key, or a form asking one would be answered with the other.
  const start = answer('Qual sua disponibilidade para início?');
  assert.notEqual(start.key, 'full_time_schedule');
});

test('the pre-existing compliance questions still map to their declarations', () => {
  assert.equal(
    answer('Você é sócio, controlador, membro do conselho de administração ou executivo de outra empresa?').key,
    'conflict_of_interest',
  );
  assert.equal(answer('Nos últimos 5 anos, você é ou foi Agente Público?').key, 'public_agent_last_5y');
  assert.equal(
    answer('Você tem relação com algum fornecedor ou prestador de serviços para a empresa?').key,
    'conflict_of_interest',
  );
  assert.equal(answer('Possui disponibilidade para viagens?').key, 'willing_to_travel');
  assert.equal(answer('Você tem disponibilidade pra mudança?').key, 'willing_to_relocate');
});

// The negative skills list. Without it the model knows only what the candidate HAS used,
// so "você tem experiência com Quarkus?" had no honest answer and blocked the form —
// eight applications died on that one question.
test('known-unknown technologies are stated as a negative, not left to inference', () => {
  const kb = loadProfile().kb as Record<string, any>;
  assert.ok(Array.isArray(kb.not_experienced) && kb.not_experienced.length > 0, 'KB must list them');
  const facts = factsBlock(kb as never, 'pt');
  assert.match(facts, /Technologies NOT used/);
  for (const tech of kb.not_experienced) {
    assert.ok(facts.includes(tech), `${tech} should appear in the negative list`);
  }
  // Quarkus must not also appear among the positive skills, or the facts contradict
  // themselves and the model is right to refuse.
  const skillsSection = facts.split('Technologies NOT used')[0];
  assert.doesNotMatch(skillsSection, /Quarkus/);
});

test('logistics facts reach the model as yes/no, not as prose it must interpret', () => {
  const facts = factsBlock(loadProfile().kb as never, 'pt');
  assert.match(facts, /home-office setup[^;]*yes/i);
  assert.match(facts, /full business-day availability[^;]*yes/i);
});
