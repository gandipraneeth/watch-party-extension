# Watch Party — Privacy Policy

_Last updated: 2026-12-18. Applies to the Watch Party Chrome extension, version 1.0.1._

Watch Party is a local-only extension. It has **no server, no accounts, no
analytics, no advertising, and makes no network requests of its own.** Nothing
the extension stores is sent anywhere. The only data that ever leaves your
device is an invite link that **you** choose to copy and share.

## What is stored, and where

All storage is inside your own browser, via the Chrome extension storage APIs:

**Room state — `chrome.storage.local`** (key `party:<CODE>`), one record per
party you create or join in this browser:

- the 6-character room code,
- the video page URL the party was created on,
- the playback position in seconds, whether the video is playing or paused,
  and the playback rate,
- the timestamps (wall-clock times) when the room was created and when that
  position was recorded, used to calculate where the video should be now,
  to correct drift between tabs, and to expire rooms after about 6 hours,
- the numeric tab ID of the tab that created the room (an internal browser
  tab number, not an account or device identifier).

**Tab-to-room mapping — `chrome.storage.session`** (key `tabRoom:<tabId>`,
falling back to `chrome.storage.local` only if session storage is unavailable):
which room code each of your tabs currently belongs to. Session storage is
cleared automatically when the browser closes.

That is everything. The extension does **not** store your name, email address,
browsing history, page titles, form input, cookies, or anything else.

## What an invite link contains

An invite link is an ordinary video URL with two parameters added by the
extension: `party=<room code>` and `t=<timestamp in seconds>`. For example:
`https://www.youtube.com/watch?v=VIDEO_ID&party=K7PX2Q&t=754`. It contains the
video URL, the room code, and the timestamp — nothing about you. Anyone who
has the link can open it, so share it the way you would share any link.

## What is NOT collected

- No network calls: the extension contains no `fetch`, `XMLHttpRequest`, or
  WebSocket code and contacts no server.
- No analytics, telemetry, crash reporting, advertising, or tracking of any
  kind.
- No accounts, sign-in, or personal information.
- No sale or sharing of data with third parties — there is no data collection
  to share.

Playback synchronisation happens between tabs **within your own browser**,
through the extension's local background worker. The extension cannot see or
message other people's browsers.

## How to delete your data

- **Leave a party** (Leave button in the popup or the in-page overlay): your
  tab is removed from the room. When the last tab leaves a room — or is
  closed — the room's stored state is deleted from `chrome.storage.local`.
- **Close the browser**: the tab-to-room mapping in session storage is cleared
  automatically.
- **Remove the extension**: Chrome deletes all of the extension's local and
  session storage, including any remaining room state.

## Permissions and privacy

The extension requests only `storage`, `activeTab`, and `scripting`, plus host
access to `https://*.youtube.com/*` so its content script can run automatically
on YouTube. On other video pages it runs only when you click "Enable on this
tab". It does not request the broad `tabs` permission or access to any other
website.

## Changes

If a future version changes what is stored or adds any network feature (for
example an optional sync server), this policy will be updated before that
version is released, and the change will be described in the release notes.

## Contact

Questions or concerns: https://github.com/gandipraneeth/watch-party-extension/issues
