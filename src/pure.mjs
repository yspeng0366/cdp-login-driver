// Pure helpers for cdp-login-driver. No I/O, no network, no secrets.
// Tested by test/pure.test.mjs with node:test (stdlib only).

// Pick the button to click: first element whose visible text matches one
// of `texts` (case-insensitive, trimmed), skipping disabled or hidden ones.
// `elements` is a plain list of { text, disabled, visible } — the driver
// builds it from the live DOM, this function only decides.
// Returns the index, or -1 when nothing matches.
export function pickButton(elements, texts) {
  const wanted = texts.map((t) => t.trim().toLowerCase());
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (el.disabled || !el.visible) continue;
    if (wanted.includes((el.text || '').trim().toLowerCase())) return i;
  }
  return -1;
}

// Pick the input to type into: first visible input whose type is not
// hidden / checkbox / radio. Returns the index, or -1.
export function pickInput(inputs) {
  const skipped = new Set(['hidden', 'checkbox', 'radio']);
  for (let i = 0; i < inputs.length; i++) {
    const el = inputs[i];
    if (!el.visible) continue;
    if (skipped.has((el.type || '').toLowerCase())) continue;
    return i;
  }
  return -1;
}

// Normalise a one-time code read from a file: trim, drop spaces and
// dashes people paste around codes. '' means "no code yet".
export function normalizeCode(raw) {
  return (raw || '').trim().replace(/[\s-]+/g, '');
}

// Case-insensitive substring check: is the page showing this marker?
export function isMarkerPresent(text, marker) {
  return (text || '').toLowerCase().includes((marker || '').toLowerCase());
}

// Scrub a log line before it is written: digit runs of 4+ (codes) and
// anything shaped like an email address become [redacted]. Codes and
// identifiers must never reach the log file.
export function redactForLog(text) {
  return (text || '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted]')
    .replace(/\d{4,}/g, '[redacted]');
}

// One stage's timeout in milliseconds (config gives minutes).
export function stageTimeoutMs(stage) {
  return (stage.timeout_minutes || 10) * 60000;
}

// Retry bookkeeping: attempt is 0-based, maxAttempts counts tries.
export function attemptsLeft(attempt, maxAttempts) {
  return attempt < maxAttempts;
}

// Minimal YAML-subset parser for this project's config shape only:
// top-level `key: value` scalars, `key:` followed by a `- item` list of
// strings, and a `stages:` list of maps with scalar fields plus a
// `submit_texts:` string list. Anything else raises instead of
// silently mis-parsing. No dependency.
const STAGE_KEYS = new Set(['wait_for', 'code_file', 'timeout_minutes', 'submit_texts']);

export function parseConfig(text) {
  const cfg = {};
  let section = null; // { key, items } for a plain top-level list
  let inStages = false;
  let currentStage = null;
  let inStageList = false; // inside a stage's submit_texts list
  for (const rawLine of (text || '').split('\n')) {
    const line = rawLine.replace(/#.*$/, ''); // strip comments
    if (!line.trim()) continue;
    const indent = line.match(/^ */)[0].length;
    const body = line.trim();
    if (indent === 0) {
      const m = body.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
      if (!m) throw new Error(`bad config line: ${body}`);
      section = null;
      inStages = false;
      currentStage = null;
      inStageList = false;
      if (m[2] === '') {
        if (m[1] === 'stages') {
          cfg.stages = [];
          inStages = true;
        } else {
          section = { key: m[1], items: [] };
          cfg[m[1]] = section.items;
        }
      } else {
        cfg[m[1]] = parseScalar(m[2]);
      }
      continue;
    }
    if (body.startsWith('- ')) {
      const item = body.slice(2).trim();
      const stageStart = item.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
      if (inStages && stageStart && STAGE_KEYS.has(stageStart[1])) {
        currentStage = {};
        cfg.stages.push(currentStage);
        inStageList = false;
        if (stageStart[1] === 'submit_texts') {
          currentStage.submit_texts = [];
          inStageList = true;
        } else {
          currentStage[stageStart[1]] = parseScalar(stageStart[2]);
        }
        continue;
      }
      if (inStageList && currentStage) {
        currentStage.submit_texts.push(parseScalar(item));
        continue;
      }
      if (!section) throw new Error(`list item outside a section: ${body}`);
      section.items.push(parseScalar(item));
      continue;
    }
    const kv = body.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (!kv) throw new Error(`bad config line: ${body}`);
    if (inStages && currentStage) {
      if (kv[1] === 'submit_texts') {
        currentStage.submit_texts = [];
        inStageList = true;
      } else {
        currentStage[kv[1]] = parseScalar(kv[2]);
      }
      continue;
    }
    throw new Error(`bad config line: ${body}`);
  }
  return cfg;
}

function parseScalar(value) {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  if (/^-?\d+$/.test(v)) return Number(v);
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}
