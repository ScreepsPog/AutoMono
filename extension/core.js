/* Auto Mono core: measures left and right, decides when audio is one-sided,
   and builds the Web Audio graph that crossfades between stereo and a mono mix.
   The audio itself is mixed by the browser's native (C++) audio nodes; this script only
   reads two small level snapshots five times a second while something plays.
   Loaded in the page (main world), in the offscreen capture page, and by the Node tests. */
(function (root) {
  'use strict';

  const DEFAULTS = Object.freeze({
    imbalanceDb: 18, // one side at least this much louder than the other = one-sided
    balancedDb: 6,   // sides within this much of each other = balanced stereo
    triggerSec: 1,   // one-sided for this long -> switch to mono
    revertSec: 2,    // steadily balanced for this long -> back to stereo (0 = stay mono)
    silenceDb: -55,  // louder side below this = quiet
    stopSec: 0,      // quiet for this long -> reset to stereo (0 = never: pauses and gaps keep mono)
  });

  const FLOOR_DB = -120;
  const FFT = 1024;
  // The DynamicsCompressor adds its own make-up gain (about +1.14 dB at these settings); undo it.
  const MONO_LEVEL = 0.877;

  function toDb(rms) {
    return rms > 1e-6 ? 20 * Math.log10(rms) : FLOOR_DB;
  }

  // Gain for the L+R sum: 1 when only one side has sound (keeps its level), 0.5 when both are equal.
  function mixWeight(lRms, rRms) {
    const sum = lRms + rRms;
    return sum > 1e-9 ? Math.max(lRms, rRms) / sum : 0.5;
  }

  function mergeOptions(next) {
    const o = { ...DEFAULTS };
    if (next) {
      for (const k of Object.keys(DEFAULTS)) {
        const v = Number(next[k]);
        if (next[k] !== undefined && next[k] !== null && next[k] !== '' && Number.isFinite(v)) o[k] = v;
      }
    }
    return o;
  }

  function createDetector(options) {
    let o = mergeOptions(options);
    let mono = false;
    let oneSided = 0;
    let balanced = 0;
    let quiet = 0;
    const reset = () => { mono = false; oneSided = 0; balanced = 0; quiet = 0; };
    return {
      get mono() { return mono; },
      setOptions(next) { o = mergeOptions(next); },
      reset,
      // lDb/rDb: current level of each side; dt: seconds since the last update. Returns mono or not.
      update(lDb, rDb, dt) {
        if (Math.max(lDb, rDb) < o.silenceDb) {
          // quiet changes nothing, unless stopSec is set
          quiet += dt;
          if (o.stopSec > 0 && quiet >= o.stopSec) reset();
          return mono;
        }
        quiet = 0;
        const diff = Math.abs(lDb - rDb);
        if (diff >= o.imbalanceDb) { oneSided += dt; balanced = 0; }
        else if (diff <= o.balancedDb) { balanced += dt; oneSided = 0; }
        if (!mono && oneSided >= o.triggerSec) { mono = true; balanced = 0; }
        else if (mono && o.revertSec > 0 && balanced >= o.revertSec) { mono = false; oneSided = 0; }
        return mono;
      },
    };
  }

  function stereoize(node) {
    node.channelCount = 2;
    node.channelCountMode = 'explicit';
    node.channelInterpretation = 'speakers';
  }

  // connect/disconnect: the original AudioNode methods, so the page hook never sees our own wiring.
  //   input -> splitter -> L/R analysers
  //   input -> stereoGain -------------------------------------------> output
  //   splitter L+R -> monoSum (x mixWeight) -> limiter -> monoGain -> output (mono, both ears)
  // The mono branch is only wired while it is in use, so stereo playback costs two gains and a splitter.
  // Output meters (what the listener hears) exist only while someone is watching.
  function buildChain(ctx, connect, disconnect, options) {
    const link = (a, b, out) => (out === undefined ? connect.call(a, b) : connect.call(a, b, out));
    const fade = (param, value, tc) => param.setTargetAtTime(value, ctx.currentTime, tc);

    const input = ctx.createGain();
    stereoize(input);
    const split = ctx.createChannelSplitter(2);
    const anL = ctx.createAnalyser();
    const anR = ctx.createAnalyser();
    anL.fftSize = anR.fftSize = FFT;
    const stereoGain = ctx.createGain();
    const monoSum = ctx.createGain();
    monoSum.channelCount = 1;
    monoSum.channelCountMode = 'explicit';
    monoSum.channelInterpretation = 'discrete';
    monoSum.gain.value = 0.5;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.15;
    const monoGain = ctx.createGain();
    monoGain.gain.value = 0;
    const output = ctx.createGain();
    stereoize(output);

    link(input, split);
    link(split, anL, 0);
    link(split, anR, 1);
    link(input, stereoGain);
    link(stereoGain, output);
    link(monoSum, limiter);
    link(limiter, monoGain);
    link(monoGain, output);

    const buf = new Float32Array(FFT);
    const power = (an) => {
      an.getFloatTimeDomainData(buf);
      let s = 0;
      for (let i = 0; i < FFT; i++) s += buf[i] * buf[i];
      return s / FFT;
    };

    const detector = createDetector(options);
    let opts = mergeOptions(options);
    let mode = 'auto'; // 'auto' | 'mono' | 'stereo'
    let mono = false;
    let pL = 0;
    let pR = 0; // smoothed power per side
    const state = { mono: false, mode, inL: FLOOR_DB, inR: FLOOR_DB, outL: null, outR: null };

    let branchOn = false;
    let branchTimer = 0;
    function branch(on) {
      if (on) {
        clearTimeout(branchTimer);
        branchTimer = 0;
        if (!branchOn) { link(split, monoSum, 0); link(split, monoSum, 1); branchOn = true; }
      } else if (branchOn && !branchTimer) {
        branchTimer = setTimeout(() => {
          branchTimer = 0;
          if (!mono && branchOn) { disconnect.call(split, monoSum); branchOn = false; }
        }, 400); // after the fade-out
      }
    }

    function apply(nextMono) {
      if (nextMono === mono) return;
      mono = nextMono;
      branch(mono);
      fade(stereoGain.gain, mono ? 0 : 1, 0.05);
      fade(monoGain.gain, mono ? MONO_LEVEL : 0, 0.05);
      state.mono = mono;
    }

    let meters = null;
    const meterBuf = new Float32Array(256);
    const meterDb = (an) => {
      an.getFloatTimeDomainData(meterBuf);
      let s = 0;
      for (let i = 0; i < meterBuf.length; i++) s += meterBuf[i] * meterBuf[i];
      return toDb(Math.sqrt(s / meterBuf.length));
    };

    return {
      input,
      output,
      state,
      setOptions(next) { opts = mergeOptions(next); detector.setOptions(next); },
      // The sound stopped (paused, ended, muted): back to stereo so the next sound starts untouched.
      reset() {
        detector.reset();
        pL = pR = 0;
        apply(mode === 'mono');
      },
      setMode(next) {
        mode = next === 'mono' || next === 'stereo' ? next : 'auto';
        state.mode = mode;
        apply(mode === 'mono' ? true : mode === 'stereo' ? false : detector.mono);
      },
      enableMeters() {
        if (meters) return;
        const s = ctx.createChannelSplitter(2);
        const l = ctx.createAnalyser();
        const r = ctx.createAnalyser();
        l.fftSize = r.fftSize = 256;
        link(output, s);
        link(s, l, 0);
        link(s, r, 1);
        meters = { s, l, r };
      },
      disableMeters() {
        if (!meters) return;
        disconnect.call(output, meters.s);
        meters = null;
        state.outL = state.outR = null;
      },
      tick(dt) {
        const k = Math.min(1, dt / 0.3); // ~0.3 s smoothing so one snapshot can't flip anything
        pL += (power(anL) - pL) * k;
        pR += (power(anR) - pR) * k;
        const l = Math.sqrt(pL);
        const r = Math.sqrt(pR);
        const lDb = toDb(l);
        const rDb = toDb(r);
        const auto = detector.update(lDb, rDb, dt);
        apply(mode === 'mono' ? true : mode === 'stereo' ? false : auto);
        if (mono && Math.max(lDb, rDb) > opts.silenceDb) fade(monoSum.gain, mixWeight(l, r), 0.2);
        state.inL = lDb;
        state.inR = rDb;
        if (meters) {
          state.outL = meterDb(meters.l);
          state.outR = meterDb(meters.r);
        }
        return state;
      },
    };
  }

  const api = { DEFAULTS, FLOOR_DB, toDb, mixWeight, mergeOptions, createDetector, buildChain };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.__autoMonoCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
