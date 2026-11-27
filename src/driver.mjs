// cdp-login-driver — drive a remote headless Chromium through CDP and
// finish a login that needs emailed / app one-time codes.
//
// Zero dependencies, Node 22+ (built-in WebSocket, fetch, fs).
// The browser runs somewhere else (a cloud box, a VM, a container):
// start it with --remote-debugging-port=9222 and point this driver at it.
//
// What it does NOT do, on purpose:
// - It never reads email, SMS or an authenticator itself. Codes arrive
//   through files (code_file per stage): whoever owns the mailbox drops
//   the code there, the driver only polls the file. That keeps mailbox
//   credentials out of this program entirely.
// - It never logs a code or an identifier. Log lines go through
//   redactForLog() first.
// - It never clicks with JavaScript .click(). Login pages increasingly
//   listen to real input events, so it dispatches real mouse and key
//   events through CDP Input.* and types with Input.insertText after
//   selecting all (Ctrl+A), which also works in React-controlled inputs.
//
// Usage:
//   cp config.example.yaml config.yaml   # fill in your own values
//   node src/driver.mjs [--config config.yaml]
import fs from 'node:fs';
import {
  pickButton, pickInput, normalizeCode, isMarkerPresent,
  redactForLog, stageTimeoutMs, attemptsLeft, parseConfig,
} from './pure.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadConfig(path) {
  const text = fs.readFileSync(path, 'utf8');
  const cfg = parseConfig(text);
  for (const key of ['login_url', 'cdp_http', 'identifier']) {
    if (!cfg[key]) throw new Error(`config missing ${key}`);
  }
  cfg.button_texts = cfg.button_texts || [];
  cfg.stages = cfg.stages || [];
  cfg.keepalive_seconds = cfg.keepalive_seconds || 0;
  return cfg;
}

class Logger {
  constructor(path) { this.path = path; }
  write(...a) {
    const line = `${new Date().toISOString().slice(11, 19)} ${a.join(' ')}`;
    fs.appendFileSync(this.path, redactForLog(line) + '\n');
    console.log(redactForLog(line));
  }
}

// Minimal CDP client over the built-in WebSocket.
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function getPageWs(cdpHttp, log) {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`${cdpHttp}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch { /* browser not up yet */ }
    await sleep(1000);
  }
  log.write('FAIL no page target at', cdpHttp);
  throw new Error('no page target');
}

async function main() {
  const configFlag = process.argv.indexOf('--config');
  if (configFlag !== -1 && configFlag + 1 >= process.argv.length) {
    throw new Error('--config requires a file path');
  }
  const configPath = configFlag !== -1 ? process.argv[configFlag + 1] : 'config.yaml';
  const cfg = loadConfig(configPath);
  const log = new Logger(cfg.log_file || 'driver.log');

  const ws = new WebSocket(await getPageWs(cfg.cdp_http, log));
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const cdp = new CDP(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  const ev = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('eval failed');
    return r.result.value;
  };
  const pageText = () => ev(`document.body ? document.body.innerText.slice(0, 1500) : ''`);
  const pageUrl = () => ev('location.href');

  const clickAt = async (pt) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  };

  // Click the first visible, enabled button whose text matches.
  const clickText = async (texts) => {
    const els = await ev(`[...document.querySelectorAll('button, [role="button"], a')].map(e => ({ text: e.innerText || '', disabled: !!e.disabled, visible: e.offsetParent !== null }))`);
    const idx = pickButton(els, texts);
    if (idx < 0) return false;
    const pt = await ev(`(() => { const els = [...document.querySelectorAll('button, [role="button"], a')]; const el = els[${idx}]; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!pt) return false;
    await clickAt(pt);
    return true;
  };

  // Type into the first visible, typable input: click, select all, type.
  const typeInto = async (text) => {
    const inputs = await ev(`[...document.querySelectorAll('input')].map(i => ({ type: i.type || '', visible: i.offsetParent !== null }))`);
    const idx = pickInput(inputs);
    if (idx < 0) return false;
    const pt = await ev(`(() => { const inputs = [...document.querySelectorAll('input')]; const el = inputs[${idx}]; el.focus(); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!pt) return false;
    await clickAt(pt);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2 });
    await cdp.send('Input.insertText', { text });
    return true;
  };

  const waitFor = async (marker, seconds) => {
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end) {
      const t = await pageText().catch(() => '');
      if (isMarkerPresent(t, marker)) return true;
      await sleep(2000);
    }
    return false;
  };

  // Poll a code file until a new, non-empty code appears (or timeout).
  // `last` is the previous code, so a stale file never replays.
  const waitCode = (path, minutes, last) => new Promise((res) => {
    const end = Date.now() + minutes * 60000;
    const tick = () => {
      try {
        const v = normalizeCode(fs.readFileSync(path, 'utf8'));
        if (v && v !== last) return res(v);
      } catch { /* file not written yet */ }
      if (Date.now() > end) return res(null);
      setTimeout(tick, 3000);
    };
    tick();
  });

  // --- Stage 0: identifier -------------------------------------------------
  await cdp.send('Page.navigate', { url: cfg.login_url });
  await sleep(5000);
  const inputs0 = await ev(`[...document.querySelectorAll('input')].map(i => ({ type: i.type || '', visible: i.offsetParent !== null }))`);
  if (pickInput(inputs0) < 0) {
    await clickText(cfg.button_texts);
    await sleep(2500);
  }
  if (!await typeInto(cfg.identifier)) { log.write('FAIL no input for identifier'); process.exit(1); }
  await sleep(1000);
  const vals = await ev(`[...document.querySelectorAll('input')].map(i => i.value).join(' ')`);
  if (!vals.includes(cfg.identifier)) { log.write('FAIL identifier not in input'); process.exit(1); }
  log.write('GATE1 OK');
  await clickText(['continue']);

  // --- Stages 1..n: one-time codes ----------------------------------------
  for (let s = 0; s < cfg.stages.length; s++) {
    const stage = cfg.stages[s];
    if (!await waitFor(stage.wait_for, 25)) {
      log.write(`FAIL stage ${s + 1} marker not found:`, stage.wait_for);
      log.write('PAGE', await pageText().catch(() => ''));
      process.exit(1);
    }
    log.write(`WAITING_CODE stage ${s + 1}`);
    let last = null;
    let ok = false;
    for (let a = 0; attemptsLeft(a, 3) && !ok; a++) {
      const code = await waitCode(stage.code_file, a === 0 ? stage.timeout_minutes : 8, last);
      if (!code) { log.write(`TIMEOUT_CODE stage ${s + 1}`); process.exit(1); }
      last = code;
      await typeInto(code);
      await sleep(3000);
      let text = await pageText();
      if (isMarkerPresent(text, stage.wait_for)) {
        await clickText(stage.submit_texts || ['next', 'continue']);
        await sleep(3000);
        text = await pageText();
      }
      if (!isMarkerPresent(text, stage.wait_for)) ok = true;
      else log.write(`RETRY_CODE stage ${s + 1} attempt ${a + 1}`);
    }
    if (!ok) { log.write(`FAIL code stage ${s + 1}`); process.exit(1); }
    log.write(`GATE${s + 2} OK`);
  }

  log.write('FINAL url=', await pageUrl());
  log.write('FINAL text=', (await pageText()).replace(/\n/g, ' | ').slice(0, 900));
  // Keep the session alive so a human (or the next step) can use it.
  if (cfg.keepalive_seconds > 0) await sleep(cfg.keepalive_seconds * 1000);
  log.write('END');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
