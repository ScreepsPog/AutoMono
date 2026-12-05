// End-to-end check of the real extension in a throwaway headless Brave profile.
// Needs the test server on :8765 (python -m http.server 8765). Usage: node tools/e2e-brave.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const BRAVE = process.env.BRAVE || 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe';
const EXT = resolve(import.meta.dirname, '../extension');
const PORT = 9333;
const profile = mkdtempSync(join(tmpdir(), 'automono-e2e-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const brave = spawn(BRAVE, [
  '--headless=new', `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`,
  `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
  '--no-first-run', '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });

async function targets() {
  for (let i = 0; i < 40; i++) {
    try { return await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { await wait(250); }
  }
  throw new Error('Brave did not open its debugging port');
}

function session(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  };
  const ready = new Promise((r) => (ws.onopen = r));
  const send = async (method, params = {}) => {
    await ready;
    const n = ++id;
    ws.send(JSON.stringify({ id: n, method, params }));
    return new Promise((r) => pending.set(n, r));
  };
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
    return r.result.result.value;
  };
  return { send, evaluate, close: () => ws.close() };
}

const results = {};
let ok = true;
const check = (name, pass, detail) => { results[name] = { pass, detail }; if (!pass) ok = false; };
try {
  await wait(2500);
  let list = await targets();
  for (let i = 0; i < 20 && !list.some((t) => t.type === 'service_worker'); i++) { await wait(250); list = await targets(); }
  const sw = list.find((t) => t.type === 'service_worker' && t.url.startsWith('chrome-extension://'));
  check('extension loaded (service worker running)', !!sw, sw && sw.url);
  if (!sw) throw new Error('extension did not load; Brave may not allow --load-extension');

  const page = list.find((t) => t.type === 'page');
  const s = session(page.webSocketDebuggerUrl);
  await s.send('Page.enable');
  await s.send('Page.navigate', { url: 'http://localhost:8765/test/' });
  await wait(1500);
  check('page hook present', await s.evaluate('!!window[Symbol.for("automono.hooked")]'));

  const snap = `window.autoMonoLatest.hooks.map(h => ({ label: h.label, mono: h.mono, inL: Math.round(h.inL), inR: Math.round(h.inR), outL: h.outL && Math.round(h.outL), outR: h.outR && Math.round(h.outR) }))`;
  await s.evaluate(`document.querySelector('[data-file="left.wav"]').click()`);
  await wait(4500);
  const left = await s.evaluate(snap);
  check('left-only file -> mono, ears equal (bridge injected on sound, settings applied)',
    left.length === 1 && left[0].mono && left[0].outL === left[0].outR, left);

  // pausing keeps mono; a different file in the same player starts fresh
  await s.evaluate(`document.getElementById('el').pause()`);
  await wait(3000);
  const paused = await s.evaluate(snap);
  await s.evaluate(`document.getElementById('el').play()`);
  await wait(300);
  const resumed = await s.evaluate(snap);
  check('pause 3 s keeps mono, resumes in mono', paused[0].mono && resumed[0].mono, { paused, resumed });
  await s.evaluate(`(() => { const el = document.getElementById('el'); el.src = 'tones/center.wav'; el.play(); })()`);
  await wait(700);
  const next = await s.evaluate(snap);
  check('a stereo file next in the same player plays stereo at once', !next[0].mono && next[0].label.includes('center'), next);
  await s.evaluate(`document.querySelector('[data-file="left.wav"]').click()`);
  await wait(2500);

  // per-site setting through chrome.storage -> bridge -> hook
  const swS = session(sw.webSocketDebuggerUrl);
  await swS.evaluate(`chrome.storage.sync.set({ sites: { localhost: 'stereo' } })`);
  await wait(1500);
  const off = await s.evaluate(snap);
  check('site set to Off -> passes stereo through', off.length === 1 && !off[0].mono, off);
  await swS.evaluate(`chrome.storage.sync.set({ sites: {} })`);
  await wait(2500);
  const back = await s.evaluate(snap);
  check('site back to Auto -> mono again', back.length === 1 && back[0].mono, back);

  // Alt+Shift+M = toggleEnabled() (the commands handler)
  await swS.evaluate(`toggleEnabled()`);
  await wait(1500);
  const offAll = await s.evaluate(snap);
  const offTitle = await swS.evaluate(`chrome.action.getTitle({})`);
  check('shortcut turns it off -> stereo, title says off', offAll.length === 1 && !offAll[0].mono && offTitle.includes(': off'), { offAll, offTitle });
  await swS.evaluate(`toggleEnabled()`);
  await wait(2500);
  const onAll = await s.evaluate(snap);
  const onTitle = await swS.evaluate(`chrome.action.getTitle({})`);
  check('shortcut turns it back on -> mono, title says on', onAll.length === 1 && onAll[0].mono && onTitle.includes(': on'), { onAll, onTitle });
  const popup = await swS.evaluate(`chrome.action.getPopup({})`);
  check('icon click opens the menu', popup.endsWith('/popup.html'), popup);

  // The click menu, opened as a tab for the test page's tab (popups can't be opened headless).
  const extId = new URL(sw.url).host;
  const tabId = await swS.evaluate(`chrome.tabs.query({}).then(ts => ts.find(t => t.url.startsWith('http://localhost')).id)`);
  const menuTarget = await (await fetch(`http://127.0.0.1:${PORT}/json/new?chrome-extension://${extId}/popup.html?tab=${tabId}`, { method: 'PUT' })).json();
  const m = session(menuTarget.webSocketDebuggerUrl);
  await wait(2500);
  const read = `({ state: document.getElementById('state').textContent, why: document.getElementById('why').textContent,
    on: document.getElementById('enabled').getAttribute('aria-checked'),
    mode: document.querySelector('#mode [aria-checked="true"]').dataset.mode, modeLabel: document.getElementById('modeLabel').textContent,
    barL: parseFloat(document.getElementById('barL').style.width), barR: parseFloat(document.getElementById('barR').style.width),
    barOut: parseFloat(document.getElementById('barOut').style.width), mono: document.getElementById('status').classList.contains('is-mono') })`;
  const menu = await m.evaluate(read);
  check('menu shows Mono, why, mode Auto, live bars', menu.state === 'Mono' && menu.why.includes('left ear') && menu.mode === 'auto'
    && menu.modeLabel === 'Mode on localhost' && menu.barL > 30 && menu.barR < 10 && menu.barOut > 30 && menu.mono, menu);
  await m.evaluate(`document.querySelector('#mode [data-mode="stereo"]').click()`);
  await wait(1500);
  const asStereo = await m.evaluate(read);
  const pageStereo = await s.evaluate(snap);
  check('menu: Stereo mode -> page stereo, menu says Stereo', asStereo.state === 'Stereo' && asStereo.mode === 'stereo' && !pageStereo[0].mono, { asStereo, pageStereo });
  await m.evaluate(`document.querySelector('#mode [data-mode="auto"]').click()`);
  await m.evaluate(`document.getElementById('enabled').click()`);
  await wait(1500);
  const asOff = await m.evaluate(read);
  check('menu switch turns it off', asOff.state === 'Off' && asOff.on === 'false' && (await swS.evaluate(`chrome.storage.sync.get('enabled').then(s => s.enabled)`)) === false, asOff);
  await m.evaluate(`document.getElementById('enabled').click()`);
  await wait(2500);
  const asOn = await m.evaluate(read);
  check('menu switch turns it back on -> Mono', asOn.state === 'Mono' && asOn.on === 'true', asOn);
  if (process.env.SHOTS) { // light and dark screenshots of the menu (SHOTS=docs to refresh the README pictures)
    const { writeFileSync } = await import('node:fs');
    await m.send('Emulation.setDeviceMetricsOverride', { width: 300, height: 400, deviceScaleFactor: 2, mobile: false });
    for (const scheme of ['light', 'dark']) {
      await m.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await wait(600);
      const shot = await m.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(process.env.SHOTS, `menu-${scheme}.png`), Buffer.from(shot.result.data, 'base64'));
    }
  }
  m.close();

  const badge = await swS.evaluate(`chrome.tabs.query({}).then(ts => Promise.all(ts.filter(t => t.url.startsWith('http://localhost')).map(t => chrome.action.getBadgeText({ tabId: t.id }))))`);
  check('toolbar badge shows M', badge.includes('M'), badge);
  swS.close();
  s.close();
} catch (e) {
  check('run', false, String(e && e.message || e));
} finally {
  brave.kill();
  await wait(1000);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
for (const [k, v] of Object.entries(results)) console.log(`${v.pass ? 'PASS' : 'FAIL'}  ${k}${v.pass ? '' : '  ' + JSON.stringify(v.detail)}`);
process.exit(ok ? 0 : 1);
