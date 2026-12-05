/* Shared by the background and the popup. */
const AUTOMONO_DEFAULTS = Object.freeze({
  enabled: true,
  imbalanceDb: 18,
  triggerSec: 1,
  revertSec: 2,
  sites: {}, // hostname -> 'auto' | 'mono' | 'stereo'
});

function automonoHost(url) {
  try {
    const u = new URL(url);
    return u.hostname || u.protocol.replace(':', '');
  } catch {
    return '';
  }
}

function automonoSiteSettings(all, url) {
  const host = automonoHost(url);
  return {
    enabled: all.enabled,
    mode: (all.sites && all.sites[host]) || 'auto',
    imbalanceDb: all.imbalanceDb,
    triggerSec: all.triggerSec,
    revertSec: all.revertSec,
  };
}

function automonoLoad() {
  return chrome.storage.sync.get(AUTOMONO_DEFAULTS);
}
