/* Auto Mono service worker. Sleeps unless something happens: a tab starts making sound,
   a page's mono state changes, or the popup is open. */
importScripts('settings.js');

const BADGE_COLOR = '#2f855a';

// ---- on/off: the switch in the click menu, or Alt+Shift+M ----
async function toggleEnabled() {
  const { enabled } = await automonoLoad();
  await chrome.storage.sync.set({ enabled: !enabled });
  return !enabled;
}

async function showEnabled(enabled) {
  const p = enabled ? 'icons/' : 'icons/off-';
  await chrome.action.setIcon({ path: { 16: p + '16.png', 32: p + '32.png' } });
  await chrome.action.setTitle({
    title: enabled ? 'Auto Mono: on' : 'Auto Mono: off',
  });
}

chrome.commands.onCommand.addListener((name) => {
  if (name === 'toggle-enabled') toggleEnabled();
});

// ---- right-click menu on the icon: this site's mode and capture, without opening the menu ----
const SITE_ITEMS = { 'site-auto': 'auto', 'site-mono': 'mono', 'site-stereo': 'stereo' };

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    const add = (o) => chrome.contextMenus.create({ contexts: ['action'], ...o });
    add({ id: 'site-auto', type: 'radio', title: 'This site: Auto' });
    add({ id: 'site-mono', type: 'radio', title: 'This site: Mono' });
    add({ id: 'site-stereo', type: 'radio', title: 'This site: Stereo' });
    add({ id: 'capture', title: 'Capture this tab’s sound (for what Auto can’t reach)' });
    refreshMenus();
  });
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function refreshMenus() {
  const tab = await activeTab();
  if (!tab) return;
  const all = await automonoLoad();
  const mode = automonoSiteSettings(all, tab.url).mode;
  const web = /^(https?|file):/.test(tab.url || '');
  for (const [id, m] of Object.entries(SITE_ITEMS)) {
    chrome.contextMenus.update(id, { checked: m === mode, enabled: web }, () => void chrome.runtime.lastError);
  }
  const capturing = (await getCaptures()).includes(tab.id);
  chrome.contextMenus.update('capture', {
    enabled: web,
    title: capturing ? 'Stop capturing this tab' : 'Capture this tab’s sound (for what Auto can’t reach)',
  }, () => void chrome.runtime.lastError);
}

async function setSiteMode(url, mode) {
  const host = automonoHost(url);
  if (!host) return;
  const { sites = {} } = await automonoLoad();
  const next = { ...sites };
  if (mode === 'auto') delete next[host];
  else next[host] = mode;
  await chrome.storage.sync.set({ sites: next });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab) return;
  if (SITE_ITEMS[info.menuItemId]) return setSiteMode(tab.url, SITE_ITEMS[info.menuItemId]);
  if (info.menuItemId === 'capture') {
    if ((await getCaptures()).includes(tab.id)) await stopCapture(tab.id);
    else {
      try {
        const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
        await startCapture(tab.id, streamId);
      } catch (e) {
        console.warn('Auto Mono capture failed:', e);
      }
    }
    refreshMenus();
  }
});

chrome.runtime.onInstalled.addListener(createMenus);
chrome.runtime.onStartup.addListener(createMenus);
chrome.tabs.onActivated.addListener(refreshMenus);
chrome.windows.onFocusChanged.addListener(refreshMenus);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  if (changes.enabled) showEnabled(changes.enabled.newValue !== false);
  refreshMenus();
});
automonoLoad().then((s) => showEnabled(s.enabled)); // the icon state does not survive a browser restart

// ---- bridge only into tabs that make sound ----
async function injectBridge(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['bridge.js'] });
  } catch {} // chrome:// pages, the web store, closed tabs
}

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.audible === true) injectBridge(tabId);
  if (info.status === 'loading') clearTab(tabId);
  if (info.url) refreshMenus();
});
chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove('tab:' + tabId);
  stopCapture(tabId);
});

// ---- badge: "M" while any source in the tab is in mono ----
// Frames report at the same moment; one at a time, or one report overwrites another's.
let modesQueue = Promise.resolve();
function recordModes(tabId, frameKey, data) {
  modesQueue = modesQueue.then(() => writeModes(tabId, frameKey, data)).catch(() => {});
  return modesQueue;
}

async function writeModes(tabId, frameKey, data) {
  const key = 'tab:' + tabId;
  const { [key]: frames = {} } = await chrome.storage.session.get(key);
  frames[frameKey] = data;
  await chrome.storage.session.set({ [key]: frames });
  const mono = Object.values(frames).some((f) => f && f.mono > 0);
  chrome.action.setBadgeText({ tabId, text: mono ? 'M' : '' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_COLOR }).catch(() => {});
}

function clearTab(tabId) {
  modesQueue = modesQueue.then(() => clearTabNow(tabId)).catch(() => {});
}

async function clearTabNow(tabId) {
  const key = 'tab:' + tabId;
  const { [key]: frames } = await chrome.storage.session.get(key);
  if (!frames) return;
  const keep = frames.capture ? { capture: frames.capture } : null; // a capture survives navigation
  if (keep) await chrome.storage.session.set({ [key]: keep });
  else await chrome.storage.session.remove(key);
  const mono = keep && keep.capture.mono > 0;
  chrome.action.setBadgeText({ tabId, text: mono ? 'M' : '' }).catch(() => {});
}

// ---- capture fallback: plays the whole tab through the mono chain in an offscreen page ----
async function getCaptures() {
  const { captures = [] } = await chrome.storage.session.get('captures');
  return captures;
}
async function setCaptures(list) {
  await chrome.storage.session.set({ captures: list });
}

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['USER_MEDIA'],
      justification: 'Plays a captured tab through the mono mix.',
    });
  } catch (e) {
    if (!String(e).includes('single offscreen')) throw e;
  }
}

async function startCapture(tabId, streamId) {
  const tab = await chrome.tabs.get(tabId);
  await ensureOffscreen();
  const settings = automonoSiteSettings(await automonoLoad(), tab.url);
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'start', tabId, streamId, settings });
  if (!res || !res.ok) throw new Error((res && res.error) || 'capture failed');
  const list = await getCaptures();
  if (!list.includes(tabId)) await setCaptures([...list, tabId]);
}

async function stopCapture(tabId) {
  const list = await getCaptures();
  if (!list.includes(tabId)) return;
  const rest = list.filter((id) => id !== tabId);
  await setCaptures(rest);
  if (await chrome.offscreen.hasDocument()) {
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop', tabId }).catch(() => {});
    if (!rest.length) await chrome.offscreen.closeDocument().catch(() => {}); // nothing left running
  }
  await recordModes(tabId, 'capture', { hooks: 0, mono: 0, skipped: 0 });
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'sync') return;
  const list = await getCaptures();
  if (!list.length) return;
  const all = await automonoLoad();
  for (const tabId of list) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab) chrome.runtime.sendMessage({ target: 'offscreen', type: 'settings', tabId, settings: automonoSiteSettings(all, tab.url) }).catch(() => {});
  }
});

// ---- messages ----
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || msg.target === 'offscreen') return;
  switch (msg.type) {
    case 'getSettings':
      automonoLoad().then((all) => reply(automonoSiteSettings(all, (sender.tab && sender.tab.url) || sender.url)));
      return true;
    case 'modes': {
      const tabId = msg.tabId != null ? msg.tabId : sender.tab && sender.tab.id;
      if (tabId == null) return;
      let data = msg.data;
      if (typeof data === 'string') { try { data = JSON.parse(data); } catch { return; } }
      recordModes(tabId, msg.frame || 'f' + sender.frameId, data);
      return;
    }
    case 'popupOpened': // make sure the tab can report, even if it has not made a sound yet
      injectBridge(msg.tabId);
      getCaptures().then((list) => reply({ capturing: list.includes(msg.tabId) }));
      return true;
    case 'watchCapture':
      getCaptures().then((list) => {
        if (list.includes(msg.tabId)) chrome.runtime.sendMessage({ target: 'offscreen', type: 'watch', tabId: msg.tabId }).catch(() => {});
      });
      return;
    case 'startCapture':
      startCapture(msg.tabId, msg.streamId).then(
        () => reply({ ok: true }),
        (e) => reply({ ok: false, error: String((e && e.message) || e) })
      );
      return true;
    case 'stopCapture':
      stopCapture(msg.tabId).then(() => reply({ ok: true }));
      return true;
    case 'captureEnded':
      stopCapture(msg.tabId);
      return;
  }
});
