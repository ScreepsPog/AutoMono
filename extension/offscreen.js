/* Exists only while a tab is being captured. Plays that tab's sound through the mono chain. */
const core = globalThis.__autoMonoCore;
const sessions = new Map(); // tabId -> { ctx, stream, chain, watchUntil, lastKey }
let timer = 0;
let last = 0;

function siteMode(s) {
  return s.enabled ? s.mode : 'stereo';
}

async function start({ tabId, streamId, settings }) {
  stop(tabId);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });
  const ctx = new AudioContext();
  const chain = core.buildChain(ctx, AudioNode.prototype.connect, AudioNode.prototype.disconnect, settings);
  chain.setMode(siteMode(settings));
  ctx.createMediaStreamSource(stream).connect(chain.input);
  chain.output.connect(ctx.destination);
  const s = { ctx, stream, chain, watchUntil: 0, lastKey: '' };
  sessions.set(tabId, s);
  for (const t of stream.getAudioTracks()) {
    t.addEventListener('ended', () => {
      stop(tabId);
      chrome.runtime.sendMessage({ type: 'captureEnded', tabId }).catch(() => {});
    });
  }
  if (!timer) { last = performance.now(); timer = setInterval(loop, 200); }
}

function stop(tabId) {
  const s = sessions.get(tabId);
  if (!s) return;
  sessions.delete(tabId);
  for (const t of s.stream.getTracks()) t.stop();
  s.ctx.close();
  if (!sessions.size) { clearInterval(timer); timer = 0; }
}

function loop() {
  const now = performance.now();
  const dt = Math.min(0.5, (now - last) / 1000);
  last = now;
  for (const [tabId, s] of sessions) {
    const st = s.chain.tick(dt);
    const key = st.mono ? 'm' : 's';
    if (key !== s.lastKey) {
      s.lastKey = key;
      chrome.runtime.sendMessage({ type: 'modes', tabId, frame: 'capture', data: { hooks: 1, mono: st.mono ? 1 : 0, skipped: 0 } }).catch(() => {});
    }
    if (now < s.watchUntil) {
      chrome.runtime.sendMessage({
        type: 'meters',
        tabId,
        capture: true,
        data: JSON.stringify({ frame: 'Whole tab (captured)', top: true, skipped: 0, hooks: [{ id: 0, kind: 'capture', label: 'Whole tab', active: true, handedOff: false, ...st }] }),
      }).catch(() => {});
    } else if (s.watchUntil) {
      s.watchUntil = 0;
      s.chain.disableMeters();
    }
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || msg.target !== 'offscreen') return;
  if (msg.type === 'start') {
    start(msg).then(() => reply({ ok: true }), (e) => reply({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'stop') { stop(msg.tabId); reply({ ok: true }); return; }
  const s = sessions.get(msg.tabId);
  if (!s) return;
  if (msg.type === 'settings') { s.chain.setOptions(msg.settings); s.chain.setMode(siteMode(msg.settings)); }
  if (msg.type === 'watch') { s.watchUntil = performance.now() + 3000; s.chain.enableMeters(); }
});
