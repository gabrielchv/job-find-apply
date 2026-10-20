import { test } from 'node:test';
import assert from 'node:assert/strict';
import { match } from '../src/fill/core.js';

// Cases carried over from jobsearch/tools/test-matchers.js: real Greenhouse
// labels read off a live iFood form, standard EN vocabulary, and expected BR/Gupy
// vocabulary.
const CASES: [string, string][] = [
  ['Nome*', 'first_name'],
  ['Sobrenome*', 'last_name'],
  ['Nome de preferência', 'preferred_name'],
  ['E-mail*', 'email'],
  ['País*', 'country'],
  ['Telefone*', 'phone'],
  ['Localização (Cidade)*', 'city'],
  ['Você é uma Pessoa com Deficiência?*', 'pcd'],
  ['Empresa Atual / Última Empresa*', 'current_company'],
  ['Cargo Atual / Último Cargo*', 'current_title'],
  ['LinkedIn*', 'linkedin'],
  ['Quais são os seus pronomes?*', 'pronouns'],
  ['Onde você descobriu a vaga?*', 'how_did_you_hear'],
  ['Você já trabalhou no iFood?*', 'previously_worked_here'],
  ['Qual é a sua pretensão salarial?*', 'salary_expectation'],
  ['Você possui CNH?*', 'drivers_license'],

  ['First Name', 'first_name'],
  ['Last Name', 'last_name'],
  ['Email', 'email'],
  ['Phone', 'phone'],
  ['LinkedIn Profile', 'linkedin'],
  ['GitHub', 'github'],
  ['Website / Portfolio', 'portfolio'],
  ['City', 'city'],
  ['Country', 'country'],
  ['Desired Salary', 'salary_expectation'],
  ['When can you start?', 'availability'],
  ['Notice period', 'notice_period'],
  ['Are you legally authorized to work?', 'authorized_to_work'],
  ['Will you require sponsorship?', 'requires_sponsorship'],
  ['Are you willing to relocate?', 'willing_to_relocate'],
  ['How did you hear about us?', 'how_did_you_hear'],
  ['Years of experience', 'years_of_experience'],

  ['CPF', 'cpf'],
  ['RG', 'rg'],
  ['Data de nascimento', 'date_of_birth'],
  ['CEP', 'cep'],
  ['Bairro', 'neighborhood'],
  ['Cidade', 'city'],
  ['Estado (UF)', 'state'],
  ['Pretensão salarial', 'salary_expectation'],
  ['Disponibilidade para início', 'availability'],
  ['Autodeclaração de cor/raça', 'racial_declaration'],
  ['Escolaridade', 'highest_education'],
  ['Nome completo', 'full_name'],
  ['Gênero', 'gender'],
  ['Sexo', 'gender'],
  ['Situação militar', 'military_service'],
  ['Certificado de reservista', 'military_service'],
  ['Possui CNH?', 'drivers_license'],
];

test('label heuristics match real form labels', () => {
  const failures: string[] = [];
  for (const [label, expected] of CASES) {
    const got = match(label)?.key ?? null;
    if (got !== expected) failures.push(`"${label}" => expected ${expected}, got ${got}`);
  }
  assert.deepEqual(failures, []);
});

test('specific beats general: "Nome de preferência" is not first_name', () => {
  assert.equal(match('Nome de preferência')?.key, 'preferred_name');
  assert.equal(match('Sobrenome')?.key, 'last_name');
});

test('exclusions: a technology-qualified years question is refused', () => {
  assert.equal(match('Quantos anos de experiência você tem com Kubernetes?'), null);
});

test('exclusions: hybrid availability is not start availability', () => {
  assert.equal(match('Você tem disponibilidade para o modelo híbrido?'), null);
});

test('word boundaries: "privacidade" must not match city', () => {
  assert.notEqual(match('Aceito a política de privacidade')?.key, 'city');
});
