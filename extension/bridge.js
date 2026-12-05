/* Auto Mono bridge (extension's isolated world). Not loaded on every page: the background
   injects it only into tabs that start playing sound, or when the popup opens.
   Passes settings to the page hook and its state back to the extension. */
(() => {
  if (globalThis.__autoMonoBridge) return;
  globalThis.__autoMonoBridge = true;

  const toMain = (name, data) =>
    document.dispatchEvent(new CustomEvent('automono:' + name, { detail: data === undefined ? null : JSON.stringify(data) }));
  const send = (msg) => {
    try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch {} // extension reloaded: stay quiet
  };

  let settings = null;
  async function load() {
    try {
      settings = await chrome.runtime.sendMessage({ type: 'getSettings' });
      if (settings) toMain('settings', settings);
    } catch {}
  }

  document.addEventListener('automono:hello', () => settings && toMain('settings', settings));
  document.addEventListener('automono:modes', (e) => send({ type: 'modes', data: e.detail }));
  document.addEventListener('automono:meters', (e) => send({ type: 'meters', data: e.detail }));
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'watch') toMain('watch');
  });
  chrome.storage.onChanged.addListener(load);
  load();
})();
