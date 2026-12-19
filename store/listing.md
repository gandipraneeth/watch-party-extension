# Watch Party — Chrome Web Store listing (paste-ready)

All copy below is written to describe the extension exactly as built in
v1.0.1. Character counts were verified programmatically.

## Store title (11 / 45 characters)

Watch Party

(Aligned with the manifest `name`.)

## Summary (125 / 132 characters)

Watch videos together in sync (same browser): start a party, share a timestamped link, and keep every tab on the same moment.

(This is identical to the manifest `description`.)

## Detailed description (plain text, paste into the dashboard)

Watch Party keeps your video tabs playing the same video at the same moment — no accounts, no sign-up, and nothing leaves your browser.

Start a party on a video and Watch Party creates a short room code and a shareable invite link that carries the video and its current timestamp. Open the same video in another tab and join the party: play, pause, and seek in any tab are mirrored to every other tab in the room, and a drift check every few seconds quietly pulls any tab that has wandered more than 2 seconds back into sync.

HOW IT WORKS

1. Open a video. YouTube works automatically; on any other page with an HTML5 video, click "Enable on this tab" in the popup.
2. Click the Watch Party icon and press "Create party". You get a 6-character room code (no look-alike characters like 0/O or 1/I) and an invite link.
3. Open the video in your other tabs and join with the link or code. From then on, pressing play, pause, or seek anywhere keeps every tab together.
4. A small overlay on the video shows the room code and gives you "Sync now", "Play/Pause for everyone", and "Leave" without opening the popup.

SHARING WITH PEOPLE ON OTHER COMPUTERS

Send the invite link to a friend and they will open the video at the exact timestamp you shared — a simple way to say "watch from here". Once they open it, they can keep their own tabs in sync with their own party.

Please note what this version does and does not do: live play/pause/seek synchronisation works between tabs in the same browser. True real-time sync between different computers would require a sync server, which this version deliberately does not use — that is why it needs no accounts and sends no data anywhere. The invite link is how a moment is shared across devices today.

WHY WATCH PARTY

- Same video, same moment: play, pause, and seek stay in sync across your tabs, with automatic drift correction.
- Timestamped invite links: share "start at 12:34" as a single link, plus a short room code you can read aloud.
- Works on YouTube automatically, and on other HTML5 video pages when you enable it per tab.
- Private by design: no accounts, no analytics, no ads, no tracking, and no network requests. Room state is stored only in your browser's local extension storage and is deleted when the last tab leaves the room.
- Lightweight and transparent: Manifest V3, minimal permissions, and fully readable source code.

PRIVACY

Watch Party stores only what it needs to sync your tabs: the room code, the video URL, the playback position and playing/paused state, a timestamp, and which of your tabs belong to which room — all inside your browser's local extension storage. Nothing is transmitted to any server. The only thing that ever leaves your device is an invite link you choose to copy and share, which contains just the video URL, the room code, and the timestamp. Leave a party (or remove the extension) to delete the stored data. Full policy: see the privacy policy link on this listing.

## Category

**Entertainment.** The extension's sole purpose is shared video watching, which
is entertainment functionality. Productivity was considered and rejected: the
extension has no work, document, or task features, and listing it under
Productivity would misdescribe it.

## Single-purpose statement (paste into the dashboard)

Watch Party has a single purpose: synchronising video playback (play, pause, and seek position) across tabs in the same browser that have joined the same watch-party room, and generating timestamped invite links so a video moment can be shared. It performs no other function.

## Permission justifications (paste-ready, one per dashboard field)

### `storage`

The extension stores watch-party room state locally so that tabs can stay in sync and so a room survives the background service worker being suspended. Room state (room code, video URL, playback position, playing/paused state, and a timestamp) is kept in chrome.storage.local, and the mapping from each tab to its room is kept in chrome.storage.session, which is cleared when the browser closes. No stored data is transmitted anywhere; room state is deleted when the last tab leaves the room. Without this permission the extension cannot remember which tabs belong to a room or where the video should be playing.

### `activeTab`

When the user opens the extension popup, the extension needs temporary access to the current tab in order to read that tab's video URL and current playback position (to create a room and build the invite link) and to navigate the tab to an invite link when joining a party. activeTab provides exactly this access, only for the tab the user is on, and only after the user invokes the extension. The extension deliberately uses activeTab instead of the broader tabs permission, which it does not request.

### `scripting`

The extension runs automatically only on YouTube. For other pages that contain an HTML5 video, the popup offers an "Enable on this tab" button; clicking it uses chrome.scripting.executeScript to inject the extension's own bundled content script (lib/party.js and content.js) into that one tab so the video there can join a party. The injected files are packaged with the extension; no remote code is loaded or executed. Without this permission the extension could not support video pages outside YouTube, and the alternative would be requesting host access to all sites, which would be far broader than necessary.

### Host permission: `https://*.youtube.com/*`

YouTube is the primary site this extension is built for. Host access to youtube.com allows the bundled content script to run automatically on YouTube watch pages so it can find the video player, join a party when the URL contains a party invite, apply play/pause/seek synchronisation, and show the small in-page overlay. Access is limited to youtube.com over HTTPS; no other site is accessed unless the user explicitly enables the extension on a specific tab using activeTab.

### `tabs` — NOT requested

An earlier build requested `tabs`; it was removed before submission because it is not needed. Sending messages to tabs in a room, listening for tab closure, querying the active tab, and navigating the active tab to an invite link do not require the `tabs` permission, and `activeTab` covers access to the active tab's URL after the user invokes the extension. No dashboard justification is needed for this permission.

## Data-use disclosures (Privacy practices tab)

- **Does your extension collect user data?** No. Watch Party does not collect,
  transmit, sell, or share any user data. All processing happens locally in
  the user's browser.
- **Data categories:** None collected. In particular: no personally
  identifiable information, no health, financial, authentication, location,
  communication, or browsing-history data is collected or transmitted. The
  extension reads the current video page's URL and playback position locally
  (in memory and in local extension storage) solely to synchronise the user's
  own tabs; this information never leaves the device except inside an invite
  link the user explicitly copies and shares.
- **Remote code:** No. The extension executes only code packaged in the
  extension itself. It contains no `eval`, no remotely hosted scripts, and no
  network requests.
- **Limited Use certification:** I certify that this extension's use of any
  data it accesses complies with the Chrome Web Store User Data Policy,
  including the Limited Use requirements. Data accessed by the extension is
  used only to provide its single, user-facing purpose (synchronising video
  playback across the user's own tabs), is not transferred to any third party,
  is not used for advertising or any unrelated purpose, and is not read by
  humans.

## URLs for the dashboard

- **Privacy policy URL (placeholder — publish before submitting):**
  `https://gandipraneeth.github.io/watch-party-extension/privacy.html`
  This becomes live once GitHub Pages is enabled for the repository
  (Settings → Pages → deploy from the branch containing `privacy.html` at the
  repository root). Do not submit until the URL loads publicly; the Chrome Web
  Store requires a reachable privacy policy URL. The same policy ships inside
  the extension as `privacy.html` and in the repo as `PRIVACY.md`.
- **Support URL:** `https://github.com/gandipraneeth/watch-party-extension/issues`
- **Homepage URL:** `https://github.com/gandipraneeth/watch-party-extension`

## Assets in this folder

- `watch-party-1.0.1.zip` — upload package (manifest.json at zip root).
- `promo-tile-440x280.png` — small promo tile, 440×280.
- `marquee-1400x560.png` — marquee promo tile, 1400×560.
- `screenshot-1.png` — 1280×800, popup UI (create party / invite link / join).
- `screenshot-2.png` — 1280×800, in-page sync overlay over a video player.

Screenshots and promo tiles are original artwork generated for this listing.
The screenshots are faithful renderings of the extension's real popup and
overlay UI (same layout, colours, and labels as `popup.html`/`popup.css` and
`content.js`), composed programmatically because no browser was available in
the build environment; before submitting, optionally replace them with
captures from a live Chrome window if a pixel-exact capture is preferred.

## Reviewer notes (optional "notes for reviewers" field)

Watch Party synchronises playback between tabs in the same browser; it has no server component. To test: open any YouTube video in two tabs, click the extension icon in one tab and choose "Create party", then open the copied invite link (or join with the room code) in the second tab. Pressing play, pause, or seek in either tab mirrors to the other, and the in-page overlay (bottom-right) offers "Sync now", "Play/Pause for everyone", and "Leave". On non-YouTube pages with an HTML5 video, use "Enable on this tab" in the popup. No account or credentials are required, and the extension makes no network requests.
