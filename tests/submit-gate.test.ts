import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGate } from '../src/apply/submit-gate.js';
import type { FillReport } from '../src/apply/driver.js';

function report(rows: FillReport['rows'], extra: Partial<FillReport> = {}): FillReport {
  return { adapterId: 'generic', lang: 'pt', rows, errors: [], resume: { ok: false }, llm: { state: 'idle' }, hasAssessment: false, blocked: false, loginWall: false, ...extra };
}

const row = (over: Partial<FillReport['rows'][number]>): FillReport['rows'][number] => ({
  index: 0, uid: 'f', label: 'field', kind: 'text', required: false, status: 'filled', ...over,
});

test('dry-run never submits', () => {
  const d = evaluateGate(report([row({})]), { dryRun: true, submit: true });
  assert.equal(d.submit, false);
  assert.equal(d.reason, 'dry-run');
});

test('submit disabled never submits', () => {
  const d = evaluateGate(report([row({})]), { dryRun: false, submit: false });
  assert.equal(d.submit, false);
});

test('a failed (unverified) field blocks submit', () => {
  const d = evaluateGate(report([row({ status: 'failed', label: 'CPF' })]), { dryRun: false, submit: true });
  assert.equal(d.submit, false);
  assert.ok(d.reason!.includes('failed'));
});

test('a required blank field blocks submit', () => {
  const d = evaluateGate(report([row({ status: 'blank', required: true, label: 'Nome' })]), { dryRun: false, submit: true });
  assert.equal(d.submit, false);
  assert.ok(d.requiresManual);
});

test('a required consent box blocks submit', () => {
  const d = evaluateGate(report([row({ status: 'blank', required: true, consent: true, label: 'Termos' })]), { dryRun: false, submit: true });
  assert.equal(d.submit, false);
  assert.ok(d.reason!.includes('consent'));
});

test('an assessment step blocks submit', () => {
  const d = evaluateGate(report([row({})], { hasAssessment: true }), { dryRun: false, submit: true });
  assert.equal(d.submit, false);
  assert.ok(d.reason!.includes('assessment'));
});

test('a clean form submits', () => {
  const d = evaluateGate(report([row({ status: 'filled' })]), { dryRun: false, submit: true });
  assert.equal(d.submit, true);
  assert.equal(d.reason, null);
});
