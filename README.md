# 🎬 Watch Party

> Watch videos together, in sync — same video, same moment.

A Manifest V3 browser extension for shared watching. Start a party on
a video and every tab in the same browser that joins stays in live
sync — play, pause, seek, and playback rate mirrored across tabs.
Invite links carry the room code plus a starting position, so someone
on another device opens the video at the right moment; live
cross-device sync would need a server and is on the roadmap, not in
this build (see [Honest scope](#-honest-scope-mvp)).

## ✨ Features

- **Create a party** from the popup: generates a 6-character room code
  (unambiguous alphabet — no `0/O` or `1/I` mix-ups) and a shareable
  invite link carrying the video URL, room code, and current timestamp.
- **Join by link or code**: paste an invite link or bare code in the
  popup, or just open an invite link — on YouTube the content script
  auto-joins and seeks to where the room is *now* (link timestamp +
  elapsed time). On other sites, open the link then click *Enable on
  this tab*.
- **Synced playback**: play, pause, seek, and playback-rate changes in
  one tab propagate to every other tab in the room through the
  background script. Ads are isolated (ad positions are never
  broadcast, seeks are never applied mid-ad), sync pauses while a tab
  is buffering, and joining a room that is watching a different video
  is refused with an overlay warning instead of forcing a seek.
- **Drift correction**: every 5 seconds each tab compares its position
  with the room state and resyncs if it has drifted more than 2 seconds.
  Stale broadcasts (older `updatedAt` than the last one applied) are
  ignored, so a delayed message can never rewind playback.
- **Room expiry**: rooms live for about 6 hours. Joining an expired
  room restarts it at your current position instead of extrapolating
  a stale one. Room codes are validated in the background, and a code
  collision regenerates a fresh code rather than overwriting a room.
- **In-page overlay**: room code, *Sync now*, *Play/Pause for
  everyone*, and *Leave* — rendered in a shadow DOM so page styles
  can't break it (or vice versa).
- **Works on YouTube automatically**, and on any other HTML5-video page
  via the popup's *Enable on this tab* button.

## 🎯 Honest scope (MVP)

This build syncs **tabs within the same browser** using
`chrome.storage.local` — that is the live sync it provides today.
Invite links carry the **room code + starting position**: a friend on
another machine who opens your invite link starts at the right moment
and can then keep their own tabs in sync, but their play/pause/seek
actions do not reach your tabs (and vice versa).

True real-time sync *across devices* needs a server — browsers can't
message each other directly. That server is roadmap, not shipped. The
state shape and message protocol were designed so a server can drop in
without changing the content script's mental model; see
[Upgrade path](#-upgrade-path-to-real-time-cross-device-sync).

## 🚀 Install (load unpacked)

1. Clone this repository.
2. Open `chrome://extensions` in Chrome (or any Chromium browser).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select this folder.
5. Pin the Watch Party icon to the toolbar for easy access.

## 🌐 Browser support

One package, no per-browser build.

| Browser | Status |
|---|---|
| Chrome, Edge, Brave, Opera (Chromium 121+) | Supported. `minimum_chrome_version` is 121 (see the background note below). |
| Firefox 121+ (MV3) | Supported. The manifest carries `browser_specific_settings.gecko` (id `watch-party@gandipraneeth.github.io`, `strict_min_version` 121.0). For a temporary install, open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** and pick `manifest.json`. If YouTube auto-join does not trigger, check `about:addons` → Watch Party → **Permissions** and allow access to youtube.com — Firefox lets users grant/revoke host access per site. |
| Safari | Not directly supported. Safari web extensions must be converted and wrapped with Apple's Xcode tooling (`safari-web-extension-converter`) and shipped as a Mac/iOS app; this repository does not include that Xcode project. |

**Background compatibility (why 121+):** Chromium MV3 runs the
background as a service worker (`background.service_worker`);
Firefox MV3 runs it as a non-persistent event page
(`background.scripts`). The manifest declares **both** keys pointing
at the same `background.js`. Chromium 121+ ignores `scripts`, and
Firefox 121+ starts the event page even when `service_worker` is
present — but older versions of each engine reject the other key,
so no single manifest can cover pre-121 browsers; 121 is the floor
for one shared package. `background.js` is written for both models:
DOM-free, no state held in globals (everything lives in
`chrome.storage`), and all listeners registered synchronously at
the top level. The other APIs used (`storage` incl. the
`storage.session` fallback to `local`, `tabs.query`/`sendMessage`/
`update`/`onRemoved`, `runtime` messaging, and
`scripting.executeScript` with `{ target: { tabId }, files: [...] }`)
are supported by both engines; the two calls whose completion style
differs between engines (`tabs.sendMessage` broadcasts and
`scripting.executeScript`) go through helpers that accept either a
returned promise or a callback/`lastError` completion.

The popup and the in-page overlay are responsive: they fit narrow
widths and 100–150% zoom without clipping, long invite links wrap
instead of overflowing, and every button/input has a touch target
at least 44px tall (overlay buttons stack full-width on phone-width
pages). The overlay's shadow-DOM styles are fully self-contained —
page CSS cannot leak in or out. Compatibility screenshots live in
`compat/` (development artifacts — exclude that folder from store
upload zips).

## 🍿 How to use

**Create a party**

1. Open a video (YouTube works out of the box; elsewhere, click
   *Enable on this tab* in the popup first).
2. Click the Watch Party icon → **Create party**.
3. Copy the invite link and send it to friends.

**Join a party**

- Open an invite link someone sent you. On YouTube you'll seek to the
  party's current moment automatically; on other sites, click
  *Enable on this tab* after the page loads to start syncing. Live
  sync works between tabs in the same browser — a link opened on
  another device shares the starting moment only.
- Or click the Watch Party icon, paste the link or room code, and hit
  **Join party**.

**During the party**

- The overlay (bottom-right of the page) shows the room code and lets
  anyone press *Play/Pause for everyone*, *Sync now* (jump back in
  sync), or *Leave*.
- Pausing or seeking with the normal player controls also syncs
  everyone else.

## 🔐 Permissions, explained

| Permission | Why |
|---|---|
| `storage` | Room state (`party:<code>`) lives in `chrome.storage.local`; tab→room membership lives in `chrome.storage.session` (cleared when the browser closes). |
| `activeTab` | When you open the popup, lets it read the current tab's URL and video position and inject the content script on request. Temporary, per-tab, and only after you invoke the extension. |
| `scripting` | Powers *Enable on this tab*: injects the content script into non-YouTube video pages, only when you click. |
| Host: `https://*.youtube.com/*` | The content script runs automatically on YouTube. No other site is touched unless you enable it manually. |

The broad `tabs` permission is deliberately **not** requested: messaging
tabs in a room, listening for tab closure, querying the active tab, and
navigating it to an invite link don't need it, and `activeTab` already
covers the active tab's URL.

## 🕵️ Privacy

Full policy: [PRIVACY.md](PRIVACY.md) (also bundled as `privacy.html`,
linked from the popup footer).

- Everything is stored **locally** in your browser (`chrome.storage`):
  room state (code, video URL, playback position/playing state,
  timestamp, host tab ID) in local storage, tab→room membership in
  session storage.
- The extension makes **no network requests** — no analytics, no
  accounts, no tracking, no server.
- Invite links contain only the video URL, a random room code, and a
  timestamp. Sharing one shares nothing about you.
- **Leave** removes your tab from the room; when the last tab leaves
  or closes, the room's stored state is deleted. Removing the
  extension deletes all of its storage.

## 🛠️ Development

```
manifest.json        Manifest V3 declaration
background.js        Service worker: room state + message routing/broadcast
content.js           Video discovery, sync application, drift checks, overlay
lib/party.js         Pure logic (room codes, links, timestamps, drift) — UMD
popup.html/.css/.js  Toolbar popup UI
icons/               icon.svg source + generated PNGs (16/48/128)
test/party.test.js   node:test suite for lib/party.js
```

Run the tests (no dependencies, Node ≥ 18):

```bash
node --test
node --check background.js && node --check content.js && node --check popup.js && node --check lib/party.js
```

To build the store upload zip (allowlisted files only, with manifest,
version, icon-dimension, and content checks; prints the SHA-256):

```bash
node scripts/package.mjs
```

To regenerate the PNG icons from the design in `icons/icon.svg`, draw
the mark (play triangle + two party dots on a violet rounded square)
at 16/48/128 px — any image editor or a few lines of Pillow will do.

## 🔭 Upgrade path to real-time cross-device sync

The MVP's room state and message protocol are already server-shaped.
To sync across devices, add a small WebSocket room server:

- **State** (unchanged): `{ code, videoUrl, position, playing, playbackRate, createdAt, updatedAt, hostId }`,
  held in memory (or Redis) keyed by room code.
- **Client → server**: `create-party`, `join-party`, `sync-state`,
  `leave-party` — the exact message types `background.js` handles
  today, sent over `wss://…/party` instead of `chrome.runtime`.
- **Server → clients**: on `sync-state`, store the new state and fan
  out `{ type: 'party-sync', state, action }` to every other socket
  in the room — mirroring `broadcastSync()` in `background.js`.
- **Client changes**: `background.js` keeps a WebSocket per room and
  forwards messages; `content.js`, `popup.js`, and `lib/party.js`
  (drift math, link format) need no changes. Drift correction and
  echo-guard logic already tolerate network latency, since positions
  are always extrapolated from `updatedAt`.
- **Room lifecycle**: expire rooms after, say, 6 hours of inactivity;
  no accounts needed — the 6-character code (32⁶ ≈ 1.07 billion
  combinations) is the capability, same as the invite link today.

## 📄 License

MIT © 2026 Praneeth Gandi — see [LICENSE](LICENSE).

Built by [Praneeth Gandi](https://github.com/gandipraneeth).
