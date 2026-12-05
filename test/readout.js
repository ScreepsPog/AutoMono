/* Shared by the test page and its iframe: standalone mode, the live readout, and the
   "is it working" checks. Talks to the page hook through the same events the extension uses. */
(() => {
  const params = new URLSearchParams(location.search);
  const standalone = params.has('inject');

  // Standalone: the page plays the extension's part (settings + asking for meters).
  window.autoMonoStandalone = standalone;
  if (standalone) {
    document.write('<script src="../extension/core.js"><\/script><script src="../extension/hook.js"><\/script>');
    document.write('<script>document.dispatchEvent(new CustomEvent("automono:settings",{detail:JSON.stringify({enabled:true,mode:"auto"})}))<\/script>');
  }

  const latest = { hooks: [], skipped: 0, t: 0 };
  window.autoMonoLatest = latest;
  document.addEventListener('automono:meters', (e) => {
    try { Object.assign(latest, JSON.parse(e.detail), { t: Date.now() }); } catch {}
  });
  // Ask the hook for live meters, like the popup does (works with the real extension too).
  setInterval(() => document.dispatchEvent(new CustomEvent('automono:watch')), 1000);

  const fmt = (db) => (db == null ? '—' : db <= -119 ? '−∞' : db.toFixed(1));
  function verdict(h) {
    if (h.handedOff) return ['handed to page', ''];
    if (!h.active) return ['paused', ''];
    const quiet = Math.max(h.inL, h.inR) < -55;
    if (quiet) return ['quiet', ''];
    const oneSided = Math.abs(h.inL - h.inR) >= 18;
    if (h.mono) {
      const even = h.outL != null && Math.abs(h.outL - h.outR) < 1.5;
      return even ? ['MONO ✓ both ears equal', 'good'] : ['MONO (output not yet even)', 'wait'];
    }
    return oneSided ? ['one-sided, switching soon…', 'wait'] : ['STEREO ✓ balanced, left alone', 'good'];
  }

  function render() {
    const box = document.getElementById('readout');
    if (!box) return;
    const hooked = !!window[Symbol.for('automono.hooked')];
    const stale = Date.now() - latest.t > 2500;
    const banner = !hooked
      ? '<p class="bad">Auto Mono is not running on this page. Load the extension, or open this page with <code>?inject=1</code> to test its code without installing.</p>'
      : `<p class="ok">Auto Mono is running here (${standalone ? 'standalone copy' : 'extension'}).</p>`;
    const rows = stale ? [] : latest.hooks;
    const table = rows.length
      ? `<table><tr><th>Source</th><th>In L</th><th>In R</th><th>Out L</th><th>Out R</th><th>Result</th></tr>${rows
          .map((h) => {
            const [text, cls] = verdict(h);
            return `<tr><td>${h.label}</td><td>${fmt(h.inL)}</td><td>${fmt(h.inR)}</td><td>${fmt(h.outL)}</td><td>${fmt(h.outR)}</td><td class="${cls}">${text}</td></tr>`;
          })
          .join('')}</table>`
      : '<p class="muted">No hooked sound yet. Play something below.</p>';
    const skipped = !stale && latest.skipped
      ? `<p class="warn">${latest.skipped} source(s) left untouched (other site's media). Expected for the cross-origin test: use the popup's capture button.</p>`
      : '';
    box.innerHTML = banner + table + skipped;
  }
  setInterval(render, 250);
  addEventListener('DOMContentLoaded', render);
})();
