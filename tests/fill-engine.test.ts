import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { install, scan, fill } from '../src/fill/engine.js';
import { adapterFor, isChoiceLike, CONSENT, match } from '../src/fill/core.js';
import { loadProfile, resolve } from '../src/profile/index.js';

const FIXTURE = '/home/gazerah/Documents/jobsearch/tools/fixtures-greenhouse.html';

test('scan + deterministic fill on the saved Greenhouse form (zero unverified fills, zero API calls)', async () => {
  if (!existsSync(FIXTURE)) {
    test.skip?.(`fixture not found: ${FIXTURE}`);
    return;
  }

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`file://${FIXTURE}`);
    await install(page);

    const scanned = await scan(page);
    assert.ok(scanned.fields.length > 0, 'scan should find fields');
    assert.equal(scanned.adapterId, 'greenhouse', 'adapter should be detected by DOM fingerprint');

    const values = resolve(loadProfile().kb, 'pt');
    const adapter = adapterFor(scanned.adapterId);

    let attempted = 0;
    let failed = 0;
    let skipped = 0;

    for (const f of scanned.fields) {
      if (f.kind === 'file') { skipped++; continue; }
      if (isChoiceLike(f.kind) && CONSENT.test(f.label)) { skipped++; continue; }

      let key = adapter.direct[f.name] || adapter.direct[f.uid] || null;
      if (key && adapter.isOpaqueId(f.uid)) key = null;
      if (!key) {
        const m = match(f.label);
        if (m) key = m.key;
      }
      const value = key ? values[key] : null;
      if (value == null || value === '') { skipped++; continue; }

      attempted++;
      const r = await fill(page, f.index, value);
      if (!r.ok || !r.verified) failed++;
    }

    assert.ok(attempted > 0, 'the deterministic pass should fill something');
    assert.equal(failed, 0, 'every deterministic fill must verify read-back');
  } finally {
    await browser.close();
  }
});
