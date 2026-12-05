const qs = location.search;
const other = `${location.protocol}//${location.hostname === '127.0.0.1' ? 'localhost' : '127.0.0.1'}:${location.port}`;
document.getElementById('otherOrigin').textContent = other;

// 1. same-site file
const el = document.getElementById('el');
for (const b of document.querySelectorAll('[data-file]')) {
  b.addEventListener('click', () => {
    el.src = 'tones/' + b.dataset.file;
    el.loop = b.dataset.file !== 'left-then-center.wav';
    el.play();
  });
}
document.getElementById('elStop').addEventListener('click', () => el.pause());

// 2. Web Audio
let ctx = null;
let panner = null;
let voices = [];
function startWebAudio(pan) {
  if (!ctx) ctx = new AudioContext();
  ctx.resume();
  if (!voices.length) {
    panner = ctx.createStereoPanner();
    const gain = ctx.createGain();
    gain.gain.value = 0.08;
    for (const f of [220, 277.18, 329.63]) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = f;
      o.connect(gain);
      o.start();
      voices.push(o);
    }
    gain.connect(panner);
    panner.connect(ctx.destination);
  }
  panner.pan.setTargetAtTime(pan, ctx.currentTime, 0.02);
}
for (const b of document.querySelectorAll('[data-pan]')) b.addEventListener('click', () => startWebAudio(Number(b.dataset.pan)));
document.getElementById('waStop').addEventListener('click', () => {
  for (const o of voices) o.stop();
  voices = [];
  if (ctx) ctx.suspend();
});

// 3. other-site file
const xo = document.getElementById('xo');
document.getElementById('xoPlay').addEventListener('click', () => {
  xo.src = other + '/test/tones/left.wav';
  xo.play();
});
document.getElementById('xoStop').addEventListener('click', () => xo.pause());

// 4. other-site frame
document.getElementById('frame').src = other + '/test/frame.html' + qs;
