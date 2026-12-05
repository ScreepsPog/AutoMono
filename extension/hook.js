/* Auto Mono page hook (runs in the page's own world, every frame, at document_start).
   Until the page plays audio it only swaps four functions for thin wrappers: no audio context,
   no timers, no messages. Once audio plays:
   - <audio>/<video>: routed through one shared AudioContext per frame, which is suspended
     again after 5 s of nothing playing.
   - Web Audio: anything the page connects to its speakers goes through the mono chain first.
   The level check runs 5x a second, only while hooked audio is playing. */
(() => {
  'use strict';
  const FLAG = Symbol.for('automono.hooked');
  const core = globalThis.__autoMonoCore;
  try { delete globalThis.__autoMonoCore; } catch {}
  if (!core || globalThis[FLAG] || typeof AudioContext !== 'function') return;
  Object.defineProperty(globalThis, FLAG, { value: true });

  const AC = AudioContext;
  const nodeProto = AudioNode.prototype;
  const origConnect = nodeProto.connect;
  const origDisconnect = nodeProto.disconnect;
  const origCreateMES = AC.prototype.createMediaElementSource;
  const origPlay = HTMLMediaElement.prototype.play;
  const TICK_MS = 200;
  const IDLE_SUSPEND_MS = 5000;
  const WATCH_MS = 3000;

  const settings = { enabled: true, mode: 'auto' };
  let ready = false; // settings have arrived; elements wait until then
  const hooks = new Set();
  let nextId = 1;
  let skipped = 0;
  const skippedEls = new WeakSet();

  const fire = (name, data) =>
    document.dispatchEvent(new CustomEvent('automono:' + name, { detail: data === undefined ? null : JSON.stringify(data) }));
  const siteMode = () => (settings.enabled ? settings.mode : 'stereo');
  const hooksAllowed = () => settings.enabled && settings.mode !== 'stereo';

  function addHook(kind, label, chain, extra) {
    const h = Object.assign({ id: nextId++, kind, label, chain, active: false, handedOff: false }, extra);
    chain.setOptions(settings);
    chain.setMode(siteMode());
    if (metersOn) chain.enableMeters();
    hooks.add(h);
    modesChanged();
    wake();
    return h;
  }

  // ---- Web Audio: reroute connections to the speakers ----
  const ctxHooks = new WeakMap();
  let ctxCount = 0;
  function hookContext(ctx) {
    if (ctxHooks.has(ctx)) return ctxHooks.get(ctx);
    let h = null;
    if (ctx instanceof AC && ctx !== elCtx && (!ready || hooksAllowed())) {
      try {
        const chain = core.buildChain(ctx, origConnect, origDisconnect, settings);
        origConnect.call(chain.output, ctx.destination);
        h = addHook('webaudio', 'Web Audio ' + ++ctxCount, chain, { ctx });
        ctx.addEventListener('statechange', wake);
      } catch {
        h = null;
      }
    }
    ctxHooks.set(ctx, h);
    return h;
  }
  const isDest = (n) => n instanceof AudioDestinationNode;
  nodeProto.connect = function connect(dest, ...rest) {
    const mapped = isDest(dest) ? (hookContext(dest.context)?.chain.input || dest) : dest;
    const r = origConnect.call(this, mapped, ...rest);
    return r === mapped ? dest : r;
  };
  nodeProto.disconnect = function disconnect(...args) {
    if (args.length && isDest(args[0])) {
      const h = ctxHooks.get(args[0].context);
      if (h) args[0] = h.chain.input;
    }
    return origDisconnect.apply(this, args);
  };

  // ---- <audio>/<video> ----
  let elCtx = null;
  let idleSince = 0;
  const elHooks = new WeakMap();
  const pageOwned = new WeakSet(); // the page made its own source node for these: leave them alone
  const waiting = new Set();
  const volumeWatch = new WeakSet();

  // Web Audio may only read media it is allowed to: other-origin files without CORS and
  // DRM-protected media would come out silent, so those are left untouched.
  function originCheck(el) {
    if (el.mediaKeys) return 'protected';
    if (el.srcObject) return 'ok';
    const src = el.currentSrc || el.src;
    if (!src) return 'later';
    let u;
    try { u = new URL(src, location.href); } catch { return 'later'; }
    if (u.protocol === 'blob:' || u.protocol === 'data:') return 'ok';
    if (u.origin !== 'null' && u.origin === location.origin) return 'ok';
    if (el.crossOrigin !== null) return 'ok'; // loaded in CORS mode, so it is readable
    return 'cross-origin';
  }

  function describe(el) {
    const tag = el.tagName.toLowerCase();
    const src = el.currentSrc || el.src || '';
    if (el.srcObject || src.startsWith('blob:')) return tag + ' (stream)';
    let name = src.split(/[?#]/)[0].split('/').filter(Boolean).pop() || '';
    try { name = decodeURIComponent(name); } catch {}
    return name ? `${tag} ${name.slice(0, 40)}` : tag;
  }

  function resumeWithin(ctx, ms) {
    if (ctx.state === 'running') return Promise.resolve(true);
    return new Promise((done) => {
      const t = setTimeout(() => done(ctx.state === 'running'), ms);
      ctx.resume().then(
        () => { clearTimeout(t); done(ctx.state === 'running'); },
        () => { clearTimeout(t); done(false); }
      );
    });
  }

  async function tryHook(el) {
    if (!ready) { waiting.add(el); return; }
    if (!hooksAllowed() || elHooks.has(el) || pageOwned.has(el)) return;
    if (el.muted || el.volume === 0) {
      if (!volumeWatch.has(el)) {
        volumeWatch.add(el);
        el.addEventListener('volumechange', () => { if (!el.muted && el.volume > 0) tryHook(el); });
      }
      return;
    }
    const check = originCheck(el);
    if (check === 'later') return;
    if (check !== 'ok') {
      if (!skippedEls.has(el)) { skippedEls.add(el); skipped++; modesChanged(); }
      return;
    }
    if (!elCtx) {
      try { elCtx = new AC(); } catch { return; }
    }
    // A context that is not allowed to run yet would silence the element: wait for a click instead.
    if (!(await resumeWithin(elCtx, 300))) { waiting.add(el); armGesture(); return; }
    if (elHooks.has(el) || pageOwned.has(el)) return;
    let src;
    try { src = origCreateMES.call(elCtx, el); } catch { pageOwned.add(el); return; }
    const chain = core.buildChain(elCtx, origConnect, origDisconnect, settings);
    origConnect.call(src, chain.input);
    origConnect.call(chain.output, elCtx.destination);
    idleSince = performance.now();
    const h = addHook('element', describe(el), chain, { el: new WeakRef(el) });
    elHooks.set(el, h);
    // A new video or track in the same player starts in stereo; pausing keeps whatever it was.
    const fresh = () => { if (!h.handedOff) { h.chain.reset(); modesChanged(); } };
    el.addEventListener('emptied', fresh);
    el.addEventListener('loadstart', fresh);
  }

  function flushWaiting() {
    const list = [...waiting];
    waiting.clear();
    for (const el of list) tryHook(el);
  }

  const GESTURES = ['pointerdown', 'keydown', 'touchend'];
  let armed = false;
  function onGesture() {
    if (elCtx && elCtx.state !== 'running') elCtx.resume();
    for (const t of GESTURES) removeEventListener(t, onGesture, true);
    armed = false;
    flushWaiting();
  }
  function armGesture() {
    if (armed) return;
    armed = true;
    for (const t of GESTURES) addEventListener(t, onGesture, { capture: true, passive: true });
  }

  // If the page later wants its own source node for an element we already route, hand it a
  // stream of that element (one element can only ever feed one AudioContext).
  AC.prototype.createMediaElementSource = function createMediaElementSource(el) {
    const h = elHooks.get(el);
    if (h && this !== elCtx) {
      if (!h.handedOff) {
        h.handedOff = true;
        h.dest = elCtx.createMediaStreamDestination();
        origDisconnect.call(h.chain.output, elCtx.destination);
        origConnect.call(h.chain.output, h.dest);
        h.chain.setMode('stereo'); // the page's own context hook does the mono work now
        modesChanged();
      }
      const node = this.createMediaStreamSource(h.dest.stream);
      try { Object.defineProperty(node, 'mediaElement', { value: el, configurable: true }); } catch {}
      return node;
    }
    pageOwned.add(el);
    return origCreateMES.call(this, el);
  };

  const resumeIfHooked = (el) => {
    if (elHooks.has(el) && elCtx && elCtx.state !== 'running') elCtx.resume();
  };
  function onMedia(e) {
    const el = e.target;
    if (!(el instanceof HTMLMediaElement)) return;
    if (e.type === 'play') { resumeIfHooked(el); return; }
    tryHook(el);
    wake();
  }
  document.addEventListener('play', onMedia, true);
  document.addEventListener('playing', onMedia, true);
  const playWatch = new WeakSet();
  HTMLMediaElement.prototype.play = function play() {
    resumeIfHooked(this);
    if (!playWatch.has(this)) { // also catches elements that are not in the document
      playWatch.add(this);
      this.addEventListener('playing', onMedia);
    }
    return origPlay.apply(this, arguments);
  };

  // ---- the level check, only while something plays ----
  let timer = 0;
  let last = 0;
  let watchUntil = 0;
  let metersOn = false;
  let lastModes = '';
  const watching = () => performance.now() < watchUntil;

  function wake() {
    if (timer) return;
    last = performance.now();
    timer = setInterval(loop, TICK_MS);
  }

  function loop() {
    const now = performance.now();
    const dt = Math.min(0.5, (now - last) / 1000);
    last = now;
    let ticking = false;
    let elPlaying = false;
    for (const h of hooks) {
      if (h.el) {
        const el = h.el.deref();
        if (!el) { hooks.delete(h); continue; }
        const playing = !el.paused && !el.ended;
        if (playing) elPlaying = true;
        h.active = playing && !el.muted && el.volume > 0;
      } else {
        h.active = h.ctx.state === 'running';
      }
      if (h.handedOff) continue;
      if (h.active) { h.chain.tick(dt); ticking = true; } // paused: keeps its mode for when it resumes
    }
    let ctxAwake = false;
    if (elCtx && elCtx.state === 'running') {
      if (elPlaying) idleSince = now;
      else if (now - idleSince > IDLE_SUSPEND_MS) elCtx.suspend();
      else ctxAwake = true;
    }
    modesChanged();
    const watched = watching();
    if (watched) emitMeters();
    else if (metersOn) setMeters(false);
    if (!ticking && !watched && !ctxAwake) { clearInterval(timer); timer = 0; }
  }

  function modesChanged() {
    let mono = 0;
    for (const h of hooks) if (h.chain.state.mono && !h.handedOff) mono++;
    const key = hooks.size + '/' + mono + '/' + skipped;
    if (key === lastModes) return;
    lastModes = key;
    fire('modes', { hooks: hooks.size, mono, skipped });
  }

  function frameName() {
    return location.origin !== 'null' ? location.host + location.pathname : location.href;
  }

  function emitMeters() {
    fire('meters', {
      frame: frameName(),
      top: window === top,
      skipped,
      hooks: [...hooks].map((h) => {
        const el = h.el && h.el.deref();
        if (el) h.label = describe(el); // the page may have changed what it plays
        return { id: h.id, kind: h.kind, label: h.label, active: h.active, handedOff: h.handedOff, ...h.chain.state };
      }),
    });
  }

  function setMeters(on) {
    metersOn = on;
    for (const h of hooks) on ? h.chain.enableMeters() : h.chain.disableMeters();
  }

  // ---- messages from the extension's bridge (or the test page in standalone mode) ----
  document.addEventListener('automono:settings', (e) => {
    let s;
    try { s = JSON.parse(e.detail); } catch { return; }
    if (!s || typeof s !== 'object') return;
    Object.assign(settings, s);
    ready = true;
    for (const h of hooks) {
      h.chain.setOptions(settings);
      if (!h.handedOff) h.chain.setMode(siteMode());
    }
    lastModes = ''; // the bridge may be new: tell it the current state
    modesChanged();
    flushWaiting();
    wake();
  });
  document.addEventListener('automono:watch', () => {
    watchUntil = performance.now() + WATCH_MS;
    if (!metersOn) setMeters(true);
    emitMeters();
    wake();
  });
  fire('hello');
})();
