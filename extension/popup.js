/* The click menu: on/off, what is playing now with live levels, this site's mode,
   sensitivity and the capture fallback. */
const $ = (id) => document.getElementById(id);
let tab = null;
let host = '';
let all = null;
let web = false;
let capturing = false;
const frames = new Map(); // frame key -> { data, t }

const pct = (db) => (db == null ? 0 : Math.max(0, Math.min(100, ((db + 60) / 60) * 100)));
const siteMode = () => (all.sites && all.sites[host]) || 'auto';

async function save(patch) {
  all = { ...all, ...patch };
  render();
  await chrome.storage.sync.set(patch);
}

// The source shown in "Playing now": the loudest one that is playing.
function primary() {
  const now = Date.now();
  let best = null;
  let count = 0;
  let skipped = 0;
  for (const [key, f] of frames) {
    if (now - f.t > 2500) { frames.delete(key); continue; }
    skipped += f.data.skipped || 0;
    for (const h of f.data.hooks) {
      if (!h.active || h.handedOff) continue;
      count++;
      if (!best || Math.max(h.inL, h.inR) > Math.max(best.inL, best.inR)) best = h;
    }
  }
  return { h: best, count, skipped };
}

function describe(on, mode, h) {
  if (!web) return ['Not available', 'Browsers keep extensions off this page.', false];
  if (!on) return ['Off', 'Sound plays untouched everywhere.', false];
  if (!h) return ['Waiting', 'Nothing playing on this tab.', false];
  if (mode === 'stereo') return ['Stereo', 'Auto Mono leaves this site alone.', false];
  if (mode === 'mono') return ['Mono', 'Always mono on this site.', true];
  if (h.mono) {
    const side = h.inL >= h.inR ? 'left' : 'right';
    return ['Mono', `Sound was only in your ${side} ear, so both ears get it.`, true];
  }
  return ['Stereo', 'Sound is balanced, nothing changed.', false];
}

function render() {
  const on = all.enabled;
  const mode = siteMode();
  const { h, count, skipped } = primary();
  const [state, why, mono] = describe(on, mode, h);

  $('enabled').setAttribute('aria-checked', String(on));
  const st = $('status');
  st.classList.toggle('is-mono', mono);
  st.classList.toggle('is-off', !on || !web);
  $('state').textContent = state;
  $('why').textContent = why;
  $('barL').style.width = (h ? pct(h.inL) : 0) + '%';
  $('barR').style.width = (h ? pct(h.inR) : 0) + '%';
  $('barOut').style.width = (h && h.outL != null ? pct(Math.max(h.outL, h.outR)) : 0) + '%';
  $('more').hidden = count < 2;
  $('more').textContent = `${count} sounds playing; showing the loudest.`;

  $('modeBlock').classList.toggle('is-off', !on || !web);
  $('modeLabel').textContent = web ? `Mode on ${host}` : 'Mode on this site';
  for (const b of $('mode').querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.mode === mode));
  $('modeHint').textContent = {
    auto: 'Switches to mono when sound is in one ear only.',
    mono: 'Both ears always get the same sound here.',
    stereo: 'Never changes this site. Reload the page to fully release sound already playing.',
  }[mode];

  $('skipped').hidden = !on || !skipped || capturing;
  $('skipped').textContent = `${skipped} sound${skipped === 1 ? '' : 's'} here come from another site and can't be fixed from inside the page. Capture this tab to fix ${skipped === 1 ? 'it' : 'them'}.`;

  const c = $('capture');
  c.textContent = capturing ? 'Stop capturing' : 'Capture this tab';
  c.classList.toggle('on', capturing);
  c.disabled = !web;

  $('imbalanceDb').value = all.imbalanceDb;
  $('imbalanceOut').textContent = all.imbalanceDb;
  $('triggerSec').value = all.triggerSec;
  $('triggerOut').textContent = Number(all.triggerSec).toFixed(1);
  $('revertSec').value = all.revertSec;
  $('revertOut').textContent = Number(all.revertSec) === 0 ? 'never' : all.revertSec + ' s';
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== 'meters' || !tab) return;
  const fromTab = sender.tab && sender.tab.id === tab.id;
  if (!fromTab && !(msg.capture && msg.tabId === tab.id)) return;
  let data;
  try { data = JSON.parse(msg.data); } catch { return; }
  frames.set(msg.capture ? 'capture' : 'f' + sender.frameId, { data, t: Date.now() });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync' || !all) return;
  for (const [k, v] of Object.entries(changes)) all[k] = v.newValue === undefined ? AUTOMONO_DEFAULTS[k] : v.newValue;
  render();
});

function watch() {
  chrome.tabs.sendMessage(tab.id, { type: 'watch' }).catch(() => {});
  if (capturing) chrome.runtime.sendMessage({ type: 'watchCapture', tabId: tab.id }).catch(() => {});
}

async function init() {
  const forTab = Number(new URLSearchParams(location.search).get('tab')); // opened as a tab (fallback, tests)
  if (forTab) tab = await chrome.tabs.get(forTab).catch(() => null);
  else [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  all = await automonoLoad();
  host = tab ? automonoHost(tab.url) : '';
  web = !!tab && /^(https?|file):/.test(tab.url || '');
  for (const b of $('mode').querySelectorAll('button')) b.disabled = !web;
  render();
  if (!web) return;
  const res = await chrome.runtime.sendMessage({ type: 'popupOpened', tabId: tab.id }).catch(() => null);
  capturing = !!(res && res.capturing);
  render();
  setTimeout(watch, 150); // give a just-injected bridge a moment
  setInterval(watch, 1500);
  setInterval(render, 200);
}

$('enabled').addEventListener('click', () => save({ enabled: !all.enabled }));
$('mode').addEventListener('click', (e) => {
  const m = e.target.closest('button') && e.target.closest('button').dataset.mode;
  if (!m) return;
  const sites = { ...(all.sites || {}) };
  if (m === 'auto') delete sites[host];
  else sites[host] = m;
  save({ sites });
});
$('sensBtn').addEventListener('click', () => {
  const open = $('sens').hidden;
  $('sens').hidden = !open;
  $('sensBtn').setAttribute('aria-expanded', String(open));
});
for (const key of ['imbalanceDb', 'triggerSec', 'revertSec']) {
  $(key).addEventListener('input', (e) => { all[key] = Number(e.target.value); render(); });
  $(key).addEventListener('change', (e) => save({ [key]: Number(e.target.value) }));
}
$('capture').addEventListener('click', async () => {
  const b = $('capture');
  b.disabled = true;
  try {
    if (capturing) {
      await chrome.runtime.sendMessage({ type: 'stopCapture', tabId: tab.id });
      capturing = false;
      frames.delete('capture');
    } else {
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      const res = await chrome.runtime.sendMessage({ type: 'startCapture', tabId: tab.id, streamId });
      if (!res || !res.ok) throw new Error((res && res.error) || 'capture failed');
      capturing = true;
      watch();
    }
  } catch (e) {
    b.textContent = 'Could not capture';
    b.title = String((e && e.message) || e);
    setTimeout(render, 3000);
    b.disabled = false;
    return;
  }
  render();
});

init();
