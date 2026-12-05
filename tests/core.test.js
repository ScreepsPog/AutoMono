const test = require('node:test');
const assert = require('node:assert');
const core = require('../extension/core.js');

// Feed the detector a level pair for `seconds`, in 0.1 s steps; return the final mono state.
function feed(d, lDb, rDb, seconds) {
  let mono = d.mono;
  for (let t = 0; t < seconds - 1e-9; t += 0.1) mono = d.update(lDb, rDb, 0.1);
  return mono;
}

test('left-only audio switches to mono after the trigger time', () => {
  const d = core.createDetector();
  assert.strictEqual(feed(d, -12, -120, 0.8), false, 'not yet at 0.8 s');
  assert.strictEqual(feed(d, -12, -120, 0.3), true, 'mono by 1.1 s');
});

test('right-only audio switches to mono too', () => {
  const d = core.createDetector();
  assert.strictEqual(feed(d, -120, -20, 1.1), true);
});

test('balanced stereo never switches', () => {
  const d = core.createDetector();
  assert.strictEqual(feed(d, -12, -14, 30), false);
});

test('a short one-sided moment inside stereo music does not switch', () => {
  const d = core.createDetector();
  feed(d, -12, -12, 5);
  feed(d, -12, -40, 0.5); // half a second hard-panned
  assert.strictEqual(feed(d, -12, -13, 5), false);
});

test('mono goes back to stereo after revertSec of balanced audio', () => {
  const d = core.createDetector({ revertSec: 4 });
  feed(d, -12, -120, 1.5);
  assert.strictEqual(feed(d, -12, -12, 3.5), true, 'still mono at 3.5 s');
  assert.strictEqual(feed(d, -12, -12, 0.6), false, 'stereo by 4.1 s');
});

test('revertSec 0 stays mono for good', () => {
  const d = core.createDetector({ revertSec: 0 });
  feed(d, -12, -120, 1.5);
  assert.strictEqual(feed(d, -12, -12, 60), true);
});

test('two voices panned apart (ping-pong) switches and stays mono', () => {
  const d = core.createDetector();
  for (let i = 0; i < 6; i++) {
    feed(d, -12, -120, 2);
    feed(d, -120, -12, 2);
  }
  assert.strictEqual(d.mono, true);
});

test('by default quiet never resets: long gaps keep mono, no blip when sound resumes', () => {
  const d = core.createDetector();
  feed(d, -12, -120, 1.5);
  assert.strictEqual(feed(d, -90, -120, 30), true, '30 s of quiet: still mono');
  assert.strictEqual(feed(d, -12, -120, 0.2), true, 'resumes in mono straight away');
  const s = core.createDetector();
  assert.strictEqual(feed(s, -70, -120, 30), false, 'quiet never triggers');
});

test('stopSec, when set, resets to stereo after that much quiet', () => {
  const d = core.createDetector({ stopSec: 2 });
  feed(d, -12, -120, 1.5);
  assert.strictEqual(feed(d, -90, -120, 1.5), true, 'under 2 s: still mono');
  feed(d, -12, -120, 0.2);
  assert.strictEqual(feed(d, -90, -120, 2.1), false, 'quiet 2 s: stereo');
});

test('default: back to stereo after 2 s of steady balanced sound', () => {
  const d = core.createDetector();
  feed(d, -12, -120, 1.5);
  assert.strictEqual(feed(d, -12, -12, 1.8), true, 'still mono at 1.8 s');
  assert.strictEqual(feed(d, -12, -12, 0.3), false, 'stereo by 2.1 s');
});

test('balanced moments broken up by one-sided sound do not revert', () => {
  const d = core.createDetector();
  feed(d, -12, -120, 1.5);
  for (let i = 0; i < 10; i++) {
    feed(d, -12, -12, 1.5); // balanced, but never for 2 s straight
    feed(d, -12, -120, 0.5);
  }
  assert.strictEqual(d.mono, true);
});

test('in-between imbalance neither triggers nor reverts', () => {
  const d = core.createDetector();
  assert.strictEqual(feed(d, -12, -24, 30), false, '12 dB apart: not one-sided');
  feed(d, -12, -120, 1.5);
  assert.strictEqual(feed(d, -12, -24, 30), true, '12 dB apart: not balanced either');
});

test('options: sensitivity and trigger time are honoured, bad values ignored', () => {
  const d = core.createDetector({ imbalanceDb: 30, triggerSec: 0.5, revertSec: 'x' });
  assert.strictEqual(feed(d, -12, -32, 5), false, '20 dB is under a 30 dB threshold');
  assert.strictEqual(feed(d, -12, -50, 0.6), true, '38 dB for 0.6 s');
  assert.strictEqual(core.mergeOptions({ revertSec: 'x' }).revertSec, core.DEFAULTS.revertSec);
});

test('mixWeight keeps a one-sided level and halves a balanced one', () => {
  assert.strictEqual(core.mixWeight(0.5, 0), 1);
  assert.strictEqual(core.mixWeight(0, 0.3), 1);
  assert.strictEqual(core.mixWeight(0.4, 0.4), 0.5);
  assert.strictEqual(core.mixWeight(0, 0), 0.5);
});

test('toDb floors silence', () => {
  assert.strictEqual(core.toDb(0), core.FLOOR_DB);
  assert.ok(Math.abs(core.toDb(1)) < 1e-9);
  assert.ok(Math.abs(core.toDb(0.5) + 6.0206) < 1e-3);
});
