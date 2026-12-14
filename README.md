# Auto Mono

Ever watched a video where the voice only comes through one headphone? Auto Mono sends it to both ears, then switches back to stereo when the sound balances out. It runs in Brave and Chrome.

<p align="center">
  <img src="docs/menu-light.png" width="42%" alt="Light menu showing sound entering on the left channel only and playing in both ears">
  &nbsp;
  <img src="docs/menu-dark.png" width="42%" alt="Dark menu with Auto selected and the per-site Mono and Stereo overrides">
</p>

**Read the meters.** In this example, **Left in** has a signal and **Right in** is silent. The two matching bars under **You hear** show what reaches your headphones.

[Install](#install-brave) · [Controls and shortcuts](#using-it) · [Try the test page](#test)

## Install (Brave)

1. Open `brave://extensions`, turn on **Developer mode** (top right).
2. **Load unpacked** → pick the `extension` folder.
3. Pin it from the puzzle-piece menu if you want the badge: **M** means something on the tab is being played in mono.

## Using it

- **Click the icon** for the menu (light or dark, following your system or Brave's appearance setting):
  - the on/off switch (the icon turns grey when off),
  - **Playing now**: Mono / Stereo / Off / Waiting, why, and live bars for left in, right in and what you hear,
  - **Mode on this site**: Auto / Mono / Stereo.
- **Alt+Shift+M** turns it on or off without opening the menu (change it at `brave://extensions/shortcuts`).
- **Right-click the icon** to set this site's mode or capture the tab without opening the menu.
- **Capture this tab**: for the few cases the page hook can't touch
  (another site's media files, DRM video). It captures the tab's whole sound and plays it back through the same mono mix.
- **Sensitivity**: how much louder one side must be (default 18 dB), how long before switching (1 s),
  and how long the sound must stay steadily balanced before going back to stereo (2 s, or never).
  Pausing or a quiet stretch keeps the current mode, so a one-ear video stays fixed when you resume it.
  A new video or track in the same player starts in stereo, so a normal one plays as intended straight away.

## How it stays light

- On a page that never plays sound, the extension only swaps four browser functions for thin wrappers:
  no audio context, no timers, no messages. The part that talks to the extension (`bridge.js`) is only
  added to a tab once it starts making sound.
- The mixing is done by the browser's built-in audio nodes (native C++). The script only checks two small level
  snapshots 5 times a second, and only while hooked audio is playing.
- The mono mix is only wired up while it's in use. The output meters exist only while the popup or test page is open.
  The shared audio context goes to sleep after 5 s of silence.
- The background service worker sleeps unless the mono state changes. The capture page exists only while a capture is running.

## Test

```powershell
python -m http.server 8765 --directory C:\Dev\AutoMono
```

- With the extension installed: <http://localhost:8765/test/>
- Without installing (runs the extension's code directly in the page): <http://localhost:8765/test/?inject=1>
- Detector unit tests: `node --test tests/core.test.js`
- End-to-end in a throwaway headless Brave profile (server must be running): `node tools/e2e-brave.mjs`

## Limits

- Other-site media files without CORS, and DRM-protected video, are left alone (hooking them would silence them).
  Use the capture button for those.
- If a page switches an already-hooked player to another site's file, that file can come out silent.
  Set the site to **Off** and reload the page.
- Media inside closed shadow DOM that autoplays without calling `play()` isn't seen. Capture works there too.
