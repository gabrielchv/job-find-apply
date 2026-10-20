// Node-side wrapper around the in-page engine (browser-engine.js).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import type { FillResult, ScanResult } from '../types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_SRC = readFileSync(path.join(__dirname, 'browser-engine.js'), 'utf8');
// Wrap so it serializes cleanly as a function into the page context.
const ENGINE_FN = new Function(ENGINE_SRC);

export async function install(page: Page): Promise<void> {
  await page.evaluate(ENGINE_FN as () => void);
}

export async function scan(page: Page): Promise<ScanResult> {
  return page.evaluate(() => (globalThis as unknown as { __jfa: { scan(): ScanResult } }).__jfa.scan());
}

export async function fill(page: Page, index: number, value: string): Promise<FillResult> {
  return page.evaluate(
    ({ index, value }) => (globalThis as unknown as { __jfa: { fill(i: number, v: string): Promise<FillResult> } }).__jfa.fill(index, value),
    { index, value },
  );
}

export async function attachResume(page: Page, base64: string, filename: string): Promise<{ ok: boolean; reason?: string }> {
  return page.evaluate(
    ({ base64, filename }) => (globalThis as unknown as { __jfa: { attachResume(b: string, f: string): Promise<{ ok: boolean; reason?: string }> } }).__jfa.attachResume(base64, filename),
    { base64, filename },
  );
}
