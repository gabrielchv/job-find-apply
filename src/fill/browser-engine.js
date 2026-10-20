(() => {
  'use strict';

  /* In-page fill engine for job_find_apply. Injected as a raw script via
   * page.evaluate; self-contained by design (no imports, no closures over module
   * scope). Installs window.__jfa with scan() / fill() / attachResume() /
   * detect(). Ported from jobsearch/jobfill/lib/{matchers,fields,adapters}.js and
   * content/fill.js, adapted so that DOM element references never cross the page
   * boundary: scan() returns plain descriptors and keeps the live elements in an
   * internal registry keyed by descriptor.index. */

  const tick = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ------------------------------------------------------------ pure helpers */

  function norm(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function clean(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }
  function scoreOption(optionText, wanted) {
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
  function bestOption(options, wanted) {
    let best = null;
    options.forEach((text, index) => {
      const score = scoreOption(text, wanted);
      if (score && (!best || score > best.score)) best = { index, text, score };
    });
    return best;
  }

  /* ---------------------------------------------------------- label helpers */

  function cssEscape(s) {
    if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(s);
    return String(s).replace(/["\\]/g, '\\$&');
  }
  function rootOf(el) {
    const root = el.getRootNode ? el.getRootNode() : document;
    return root && root.querySelector ? root : document;
  }
  function labelFor(el) {
    const root = rootOf(el);
    const parts = [];
    const push = (raw) => {
      const text = clean(raw);
      if (!text || text.length > 300) return;
      if (parts.some((p) => p.includes(text))) return;
      parts.push(text);
    };
    if (el.id && root.querySelector) push(root.querySelector(`label[for="${cssEscape(el.id)}"]`)?.textContent);
    push(el.closest?.('label')?.textContent);
    push(el.getAttribute?.('aria-label'));
    for (const id of (el.getAttribute?.('aria-labelledby') || '').split(/\s+/).filter(Boolean)) {
      push(root.getElementById?.(id)?.textContent || root.querySelector?.(`#${cssEscape(id)}`)?.textContent);
    }
    push(el.closest?.('fieldset')?.querySelector('legend')?.textContent);
    push(el.getAttribute?.('placeholder'));
    if (!parts.length) push(nearbyText(el));
    if (!parts.length) { push(el.getAttribute?.('name')); push(el.id); }
    return clean(parts.join(' '));
  }
  function nearbyText(el) {
    let node = el.parentElement;
    for (let depth = 0; node && depth < 3; depth++, node = node.parentElement) {
      for (const child of node.children) {
        if (child === el || child.contains(el)) continue;
        if (/^(input|select|textarea|button|svg|script|style)$/i.test(child.tagName)) continue;
        const text = clean(child.textContent);
        if (text && text.length <= 200) return text;
      }
      const own = clean(Array.from(node.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' '));
      if (own) return own;
    }
    return '';
  }
  function optionLabel(el) {
    const root = rootOf(el);
    const own = el.id && root.querySelector?.(`label[for="${cssEscape(el.id)}"]`);
    if (own) return clean(own.textContent);
    const wrapping = el.closest?.('label');
    if (wrapping) {
      const clone = wrapping.cloneNode(true);
      clone.querySelectorAll('input, select, textarea').forEach((n) => n.remove());
      const t = clean(clone.textContent);
      if (t) return t;
    }
    return clean(el.getAttribute?.('aria-label') || el.value || nearbyText(el));
  }
  function groupKey(el) {
    const raw = el.getAttribute?.('name') || '';
    const stripped = raw.replace(/\[\]_?\d*$/, '').replace(/_\d+$/, '');
    if (stripped) return stripped;
    const container = el.closest?.('fieldset, [role="radiogroup"], [role="group"]');
    if (container) return container.id || container.getAttribute('aria-labelledby') || clean(container.textContent).slice(0, 60);
    return null;
  }
  function groupLabel(el) {
    const legend = el.closest?.('fieldset')?.querySelector('legend')?.textContent;
    if (legend) return clean(legend);
    const group = el.closest?.('[role="radiogroup"], [role="group"]');
    if (group?.getAttribute('aria-label')) return clean(group.getAttribute('aria-label'));
    // Gupy renders company questions as an <h3> question above the radio options,
    // with no fieldset/legend. Find that heading rather than returning "SIM".
    const q = questionText(el);
    if (q) return q;
    return labelFor(el);
  }
  function questionText(el) {
    let node = el.parentElement;
    for (let i = 0; node && i < 6; i++, node = node.parentElement) {
      let sib = node.previousElementSibling;
      while (sib) {
        const isHeading = /^H[1-6]$/.test(sib.tagName) || /question|pergunta|title/i.test(String(sib.className || ''));
        if (isHeading) {
          const t = clean(sib.textContent);
          if (t.length >= 6 && t.length <= 300) return t;
        }
        sib = sib.previousElementSibling;
      }
    }
    return '';
  }
  function isRequired(el) {
    if (el.required || el.getAttribute?.('aria-required') === 'true') return true;
    const label = labelFor(el);
    return /\*/.test(label) || /obrigat[óo]rio|required/i.test(label);
  }

  /* ---------------------------------------------------------------- fields */

  const NATIVE = 'input, select, textarea';
  const ARIA = '[role="combobox"], [role="radiogroup"], [contenteditable="true"], [contenteditable=""]';

  function deepQuery(selector, root, out, stats) {
    root = root || document;
    out = out || [];
    stats = stats || { shadowRoots: 0, closed: 0 };
    for (const el of root.querySelectorAll(selector)) out.push(el);
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) {
        stats.shadowRoots++;
        deepQuery(selector, el.shadowRoot, out, stats);
      }
    }
    return { elements: out, stats };
  }

  function isVisible(el) {
    if (!el) return false;
    if (el.type === 'hidden') return false;
    if (el.disabled || el.readOnly) return false;
    if (el.getAttribute?.('aria-hidden') === 'true') return false;
    if (el.closest?.('[hidden], [aria-hidden="true"]')) return false;
    if (el.type === 'file') return true;
    if (typeof el.getBoundingClientRect !== 'function') return !!el.offsetParent;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0 && !el.offsetParent) return false;
    return true;
  }

  function slug(s) {
    return norm(s).replace(/\s+/g, '-').slice(0, 40) || 'field';
  }

  function makeUid(el, label, seen) {
    const base = el.getAttribute?.('name') || el.id || slug(label);
    const n = (seen[base] = (seen[base] || 0) + 1);
    return n === 1 ? base : `${base}~${n}`;
  }

  function optionsOf(el) {
    if (el.tagName === 'SELECT') return Array.from(el.options).map((o) => clean(o.textContent) || o.value);
    return [];
  }

  function kindOf(el) {
    const tag = el.tagName;
    if (tag === 'SELECT') return 'select';
    if (tag === 'TEXTAREA') return 'textarea';
    if (tag === 'INPUT') {
      const t = (el.type || 'text').toLowerCase();
      if (t === 'radio' || t === 'checkbox') return 'choice';
      if (t === 'file') return 'file';
      if (t === 'submit' || t === 'button' || t === 'image' || t === 'reset') return null;
      return 'text';
    }
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (role === 'combobox' || role === 'listbox') return 'combobox';
    if (role === 'radiogroup') return 'choice-aria';
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '') return 'textarea';
    return null;
  }

  function setNative(el, value) {
    const proto =
      el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function accepted(actual, wanted) {
    const a = String(actual ?? '');
    const w = String(wanted ?? '');
    if (a === w) return { verified: true };
    if (!a.trim()) return { verified: false };
    const digits = (s) => s.replace(/\D/g, '');
    if (digits(w).length >= 6 && digits(a) === digits(w)) return { verified: true, note: 'the page reformatted it' };
    const na = norm(a);
    const nw = norm(w);
    if (na === nw) return { verified: true, note: 'the page reformatted it' };
    if (nw.length >= 4 && (na.includes(nw) || nw.includes(na))) return { verified: true, note: `the page stored it as "${a.slice(0, 40)}"` };
    return { verified: false };
  }

  async function fillText(field, value) {
    const el = field.el;
    if (el.isContentEditable) {
      el.focus?.();
      el.textContent = String(value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return { ok: true, ...accepted(el.textContent, value) };
    }
    el.focus?.();
    setNative(el, String(value));
    el.blur?.();
    return { ok: true, ...accepted(el.value, value) };
  }

  async function fillSelect(field, value) {
    const el = field.el;
    const texts = Array.from(el.options).map((o) => clean(o.textContent) || o.value);
    const byValue = Array.from(el.options).findIndex((o) => norm(o.value) === norm(value));
    const best = byValue >= 0 ? { index: byValue, score: 3, text: texts[byValue] } : bestOption(texts, value);
    if (!best) return { ok: false, verified: false, note: `no option resembling "${value}"`, options: texts.slice(0, 12) };
    const option = el.options[best.index];
    setNative(el, option.value);
    return {
      ok: true,
      verified: el.value === option.value,
      exact: best.score === 3,
      chosen: best.text,
      note: best.score === 3 ? null : `closest option to "${value}"`,
    };
  }

  async function fillChoice(field, value) {
    const labels = field.els.map((el) => optionLabel(el));
    const best = bestOption(labels, value);
    if (!best) return { ok: false, verified: false, note: `no option resembling "${value}"`, options: labels.slice(0, 12) };
    const target = field.els[best.index];
    // React/MUI radios ignore a programmatic `checked = true`; they need a real
    // click so the controlled component updates its state. Click the wrapping
    // label (the visible control), falling back to the input itself.
    const label = target.closest?.('label');
    if (label) label.click();
    else target.click();
    await tick(80);
    return { ok: true, verified: !!target.checked, exact: best.score === 3, chosen: best.text, note: best.score === 3 ? null : `closest option to "${value}"` };
  }

  async function fillChoiceAria(field, value) {
    const labels = field.options;
    const best = bestOption(labels, value);
    if (!best) return { ok: false, verified: false, note: `no option resembling "${value}"`, options: labels.slice(0, 12) };
    const target = field.els[best.index];
    target.click();
    await tick(60);
    return { ok: true, verified: target.getAttribute('aria-checked') === 'true', exact: best.score === 3, chosen: best.text, note: best.score === 3 ? null : `closest option to "${value}"` };
  }

  async function fillCombobox(field, value) {
    const el = field.el;
    const input = el.tagName === 'INPUT' ? el : el.querySelector('input:not([type=hidden])');
    el.click?.();
    if (input) input.focus?.();
    await tick(120);
    if (input) {
      setNative(input, String(value));
      await tick(220);
    }
    let list = resolveListbox(el);
    if (!list) { await tick(200); list = resolveListbox(el); }
    if (!list) { close(el, input); return { ok: false, verified: false, note: 'could not open the dropdown' }; }
    const optionEls = Array.from(list.querySelectorAll('[role="option"], li, [data-value]')).filter(isVisible);
    const labels = optionEls.map((o) => clean(o.getAttribute('aria-label') || o.textContent));
    const best = bestOption(labels, value);
    if (!best) { close(el, input); return { ok: false, verified: false, note: `dropdown had no option resembling "${value}"`, options: labels.slice(0, 12) }; }
    optionEls[best.index].click();
    await tick(150);
    const shown = clean(input?.value || el.textContent);
    return {
      ok: true,
      verified: scoreOption(shown, best.text) >= 2 || scoreOption(shown, value) >= 2,
      exact: best.score === 3,
      chosen: best.text,
      note: best.score === 3 ? null : `closest option to "${value}"`,
    };
  }

  function resolveListbox(el) {
    const root = el.getRootNode?.() || document;
    const id = el.getAttribute('aria-controls') || el.getAttribute('aria-owns');
    if (id) {
      const byId = root.getElementById?.(id) || document.getElementById(id);
      if (byId && isVisible(byId)) return byId;
    }
    const own = el.querySelector('[role="listbox"], ul, [class*="menu" i], [class*="options" i]');
    if (own && isVisible(own) && own.children.length) return own;
    const candidates = Array.from(document.querySelectorAll('[role="listbox"], [class*="menu" i][class*="open" i]')).filter((n) => isVisible(n) && n.children.length);
    return candidates.pop() || null;
  }

  function close(el, input) {
    const target = input || el;
    target.dispatchEvent?.(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }

  async function fillByKind(field, value) {
    if (value == null || value === '') return { ok: false, verified: false, note: 'no value' };
    switch (field.kind) {
      case 'select': return fillSelect(field, value);
      case 'choice': return fillChoice(field, value);
      case 'boolean': return fillChoice(field, value);
      case 'choice-aria': return fillChoiceAria(field, value);
      case 'combobox': return fillCombobox(field, value);
      case 'file': return { ok: false, verified: false, note: 'file inputs are filled via attachResume' };
      default: return fillText(field, value);
    }
  }

  /* ---------------------------------------------------------------- scan */

  const registry = [];

  function scan() {
    const found = deepQuery(`${NATIVE}, ${ARIA}`);
    const stats = { ...found.stats, seen: found.elements.length, hidden: 0, unlabeled: 0 };
    const fields = [];
    const seenUids = {};
    const consumed = new Set();
    registry.length = 0;

    for (const el of found.elements) {
      if (consumed.has(el)) continue;
      const kind = kindOf(el);
      if (!kind) continue;
      if (!isVisible(el)) { stats.hidden++; continue; }
      const wrapper = el.closest?.('[role="combobox"], [role="radiogroup"]');
      if (wrapper && wrapper !== el) continue;

      if (kind === 'choice') {
        const group = groupKey(el) || groupLabel(el);
        const members = found.elements.filter((x) => kindOf(x) === 'choice' && (groupKey(x) || groupLabel(x)) === group);
        members.forEach((m) => consumed.add(m));
        const label = groupLabel(el);
        if (!label) { stats.unlabeled++; continue; }
        const full = {
          uid: makeUid(el, label, seenUids),
          kind: members[0]?.type === 'checkbox' && members.length === 1 ? 'boolean' : 'choice',
          el,
          els: members,
          label: label.slice(0, 200),
          options: members.map((m) => optionLabel(m)),
          required: isRequired(el) || /\*|obrigat[oó]rio|required/i.test(label),
          name: el.getAttribute('name') || '',
        };
        const index = registry.length;
        registry.push(full);
        fields.push(descriptor(index, full));
        continue;
      }

      if (kind === 'choice-aria') {
        const members = Array.from(el.querySelectorAll('[role="radio"], [role="option"]'));
        if (!members.length) continue;
        members.forEach((m) => consumed.add(m));
        const label = groupLabel(el) || labelFor(el);
        if (!label) { stats.unlabeled++; continue; }
        const full = {
          uid: makeUid(el, label, seenUids),
          kind: 'choice-aria',
          el,
          els: members,
          label: label.slice(0, 200),
          options: members.map((m) => clean(m.getAttribute('aria-label') || m.textContent)),
          required: isRequired(el) || /\*|obrigat[oó]rio|required/i.test(label),
          name: el.getAttribute('name') || '',
        };
        const index = registry.length;
        registry.push(full);
        fields.push(descriptor(index, full));
        continue;
      }

      const label = labelFor(el);
      if (!label) { stats.unlabeled++; continue; }
      consumed.add(el);
      const full = {
        uid: makeUid(el, label, seenUids),
        kind,
        el,
        els: [el],
        label: label.slice(0, 200),
        options: optionsOf(el),
        required: isRequired(el),
        name: el.getAttribute('name') || '',
        maxLength: Number(el.getAttribute('maxlength')) || null,
        inputType: (el.type || '').toLowerCase(),
      };
      const index = registry.length;
      registry.push(full);
      fields.push(descriptor(index, full));
    }

    return { adapterId: detect(), fields, stats };
  }

  function descriptor(index, full) {
    return {
      index,
      uid: full.uid,
      kind: full.kind,
      label: full.label,
      options: full.options,
      required: full.required,
      name: full.name,
      inputType: full.inputType,
      maxLength: full.maxLength ?? null,
    };
  }

  function fill(index, value) {
    const field = registry[index];
    if (!field) return Promise.resolve({ ok: false, verified: false, note: `unknown field index ${index}` });
    return fillByKind(field, value);
  }

  /* ----------------------------------------------------------- adapters */

  const SIGNATURES = [
    { id: 'greenhouse', test: () => !!document.querySelector('#application-form, #resume[type="file"], [data-testid="resume-dropbox"]') || /greenhouse\.io/.test(location.hostname) },
    { id: 'gupy', test: () => /gupy\.io/.test(location.hostname) || !!document.querySelector('[class*="gupy" i], [data-testid*="gupy" i]') || /Gupy/.test(document.title) },
    { id: 'inhire', test: () => /inhire\./i.test(location.hostname) || !!document.querySelector('[class*="inhire" i]') },
    { id: 'lever', test: () => /jobs\.lever\.co/.test(location.href) || !!document.querySelector('.application-form') },
    { id: 'ashby', test: () => /ashbyhq\.com/.test(location.href) || !!document.querySelector('[class*="ashby" i]') },
  ];

  function detect() {
    for (const sig of SIGNATURES) {
      try { if (sig.test()) return sig.id; } catch (_) {}
    }
    return 'generic';
  }

  function resumeInput() {
    return (
      document.querySelector('#resume[type="file"]') ||
      document.querySelector('input[type="file"][accept*="pdf" i]') ||
      document.querySelector('input[type="file"]')
    );
  }

  async function attachResume(base64, filename) {
    const input = resumeInput();
    if (!input) return { ok: false, reason: 'no file input on this page' };
    if (!base64) return { ok: false, reason: 'no resume bytes provided' };
    try {
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], filename, { type: 'application/pdf' });
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: input.files?.length === 1, filename };
    } catch (e) {
      return { ok: false, reason: String(e.message || e) };
    }
  }

  window.__jfa = { scan, fill, attachResume, detect, resumeInput };
})();
