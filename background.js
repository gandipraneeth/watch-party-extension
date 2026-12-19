/**
 * Watch Party — background script (Manifest V3).
 *
 * One file, two background models: Chromium runs it as a service
 * worker (manifest "background.service_worker"), Firefox runs it
 * as a non-persistent event page (manifest "background.scripts").
 * The manifest declares both keys pointing here; Chromium 121+
 * ignores "scripts" and Firefox 121+ starts the event page even
 * with "service_worker" present, so a single package installs on
 * both. To stay valid in both models this file must remain
 * DOM-free (no window/document/localStorage), keep no state in
 * globals across sleeps (all state lives in chrome.storage), and
 * register every listener synchronously at the top level — all
 * three rules are followed below.
 *
 * Owns room state. Rooms live in chrome.storage.local under
 * `party:<CODE>`:
 *
 *   { code, videoUrl, position, playing, playbackRate,
 *     createdAt, updatedAt, hostId }
 *
 * `position` is the playback position (seconds) at wall-clock
 * `updatedAt` (ms epoch). Readers extrapolate the "current"
 * position with Party.expectedPosition / computeDrift.
 * Rooms expire ~6h after `createdAt`: joining an expired room
 * reseeds it at the joining tab's current position instead of
 * extrapolating a stale position. Room codes are validated
 * against the same alphabet as lib/party.js, and creating a room
 * with a code that is already taken regenerates a fresh code
 * instead of overwriting the existing room. Sync is refused when
 * a tab's video does not match the room's videoUrl.
 *
 * Tab -> room membership lives in chrome.storage.session (falling
 * back to local) under `tabRoom:<tabId>`, so state survives the
 * service worker being put to sleep.
 *
 * Message protocol (chrome.runtime.sendMessage from popup/content):
 *   { type: 'create-party', code, videoUrl, position, playing }
 *   { type: 'join-party',   code, videoUrl?, position?, playing? }
 *   { type: 'sync-state',   code, position, playing, videoUrl?, action? }
 *   { type: 'get-state',    code? }        // defaults to sender tab's room
 *   { type: 'leave-party',  code? }
 *   { type: 'get-tab-room' }               // sender tab's room code
 *
 * Broadcasts to content scripts (chrome.tabs.sendMessage):
 *   { type: 'party-sync', state, action, fromTabId }
 *
 * The state shape and message names are deliberately the same ones
 * a future WebSocket room server would use — see README "Upgrade
 * path to real-time cross-device sync".
 */

'use strict';

var PARTY_PREFIX = 'party:';
var TAB_ROOM_PREFIX = 'tabRoom:';

// Room-code validation mirrors lib/party.js (the background cannot
// load it in both the Chromium service-worker and Firefox
// event-page models without a build step). Keep in sync.
var CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
var CODE_LENGTH = 6;
var ROOM_TTL_MS = 6 * 60 * 60 * 1000;

function isValidRoomCode(code) {
  if (typeof code !== 'string') return false;
  var normalized = code.trim().toUpperCase();
  if (normalized.length !== CODE_LENGTH) return false;
  for (var i = 0; i < normalized.length; i++) {
    if (CODE_ALPHABET.indexOf(normalized[i]) === -1) return false;
  }
  return true;
}

function generateRoomCode() {
  var code = '';
  for (var i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

function isRoomExpired(state, now) {
  if (!state) return true;
  var born = Number(state.createdAt);
  if (!isFinite(born) || born <= 0) born = Number(state.updatedAt);
  if (!isFinite(born) || born <= 0) return true;
  return (typeof now === 'number' ? now : Date.now()) - born > ROOM_TTL_MS;
}

// Stable "which video" identity for a URL; mirrors
// Party.videoKeyFromUrl in lib/party.js.
function videoKeyFromUrl(url) {
  if (typeof url !== 'string' || !url) return '';
  var parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return '';
  }
  var host = parsed.hostname.replace(/^www\./, '').replace(/^m\./, '');
  if (host === 'youtu.be') {
    var shortId = parsed.pathname.replace(/^\//, '').split('/')[0];
    return shortId ? 'yt:' + shortId : '';
  }
  if (host === 'youtube.com' || host === 'music.youtube.com') {
    var v = parsed.searchParams.get('v');
    if (v) return 'yt:' + v;
    var parts = parsed.pathname.split('/').filter(Boolean);
    if ((parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed') && parts[1]) {
      return 'yt:' + parts[1];
    }
  }
  var params = [];
  parsed.searchParams.forEach(function (value, key) {
    if (key !== 'party' && key !== 't') params.push(key + '=' + value);
  });
  params.sort();
  return parsed.origin + parsed.pathname + (params.length ? '?' + params.join('&') : '');
}

function videoUrlsMatch(a, b) {
  var ka = videoKeyFromUrl(a);
  var kb = videoKeyFromUrl(b);
  if (!ka || !kb) return true;
  return ka === kb;
}

function partyKey(code) {
  return PARTY_PREFIX + String(code || '').trim().toUpperCase();
}

function tabRoomKey(tabId) {
  return TAB_ROOM_PREFIX + String(tabId);
}

function sessionArea() {
  return (chrome.storage && chrome.storage.session) || chrome.storage.local;
}

function storageGet(area, keys) {
  return new Promise(function (resolve) {
    area.get(keys, function (result) {
      resolve(result || {});
    });
  });
}

function storageSet(area, items) {
  return new Promise(function (resolve) {
    area.set(items, function () { resolve(); });
  });
}

function storageRemove(area, keys) {
  return new Promise(function (resolve) {
    area.remove(keys, function () { resolve(); });
  });
}

async function getRoomState(code) {
  if (!code) return null;
  var key = partyKey(code);
  var result = await storageGet(chrome.storage.local, key);
  return result[key] || null;
}

async function saveRoomState(state) {
  var items = {};
  items[partyKey(state.code)] = state;
  await storageSet(chrome.storage.local, items);
  return state;
}

async function deleteRoomState(code) {
  if (!code) return;
  await storageRemove(chrome.storage.local, partyKey(code));
}

/**
 * Delete a room's stored state once no tab belongs to it any more,
 * so leaving (or closing the last tab) actually removes the room
 * from chrome.storage.local instead of leaving it behind forever.
 * A later visit via an invite link simply seeds a fresh room.
 */
async function cleanupRoomIfEmpty(code) {
  if (!code) return;
  var remaining = await tabsInRoom(code);
  if (remaining.length === 0) {
    await deleteRoomState(code);
  }
}

async function getTabRoom(tabId) {
  if (tabId === undefined || tabId === null) return null;
  var key = tabRoomKey(tabId);
  var result = await storageGet(sessionArea(), key);
  return result[key] || null;
}

async function setTabRoom(tabId, code) {
  if (tabId === undefined || tabId === null) return;
  var items = {};
  items[tabRoomKey(tabId)] = code;
  await storageSet(sessionArea(), items);
}

async function clearTabRoom(tabId) {
  if (tabId === undefined || tabId === null) return;
  await storageRemove(sessionArea(), tabRoomKey(tabId));
}

/** All tab ids currently mapped to `code`. */
async function tabsInRoom(code) {
  var all = await storageGet(sessionArea(), null);
  var tabIds = [];
  Object.keys(all).forEach(function (key) {
    if (key.indexOf(TAB_ROOM_PREFIX) === 0 && all[key] === code) {
      var id = parseInt(key.slice(TAB_ROOM_PREFIX.length), 10);
      if (!isNaN(id)) tabIds.push(id);
    }
  });
  return tabIds;
}

/**
 * Send a message to a tab, tolerating both completion styles:
 * Chromium MV3 returns a promise from tabs.sendMessage when no
 * callback is given, while Firefox's chrome.* alias may return
 * undefined and report only through the callback/lastError.
 * Never rejects — a tab without a content script is expected.
 */
function sendTabMessage(tabId, message) {
  return new Promise(function (resolve) {
    var settled = false;
    function done() {
      if (!settled) { settled = true; resolve(); }
    }
    try {
      var maybePromise = chrome.tabs.sendMessage(tabId, message, function () {
        // Reading lastError marks the failure as handled; the
        // outcome is the same either way (delivery is best-effort).
        void (chrome.runtime && chrome.runtime.lastError);
        done();
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(done, done);
      }
    } catch (e) {
      done();
    }
  });
}

/** Send the latest state to every tab in the room except the sender. */
async function broadcastSync(state, action, fromTabId) {
  var tabIds = await tabsInRoom(state.code);
  await Promise.all(tabIds.map(function (tabId) {
    if (tabId === fromTabId) return Promise.resolve();
    return sendTabMessage(tabId, {
      type: 'party-sync',
      state: state,
      action: action || 'sync',
      fromTabId: fromTabId
    });
  }));
}

function makeState(fields) {
  var now = Date.now();
  var rate = Number(fields.playbackRate);
  return {
    code: String(fields.code || '').trim().toUpperCase(),
    videoUrl: fields.videoUrl || '',
    position: typeof fields.position === 'number' && isFinite(fields.position)
      ? Math.max(0, fields.position)
      : 0,
    playing: !!fields.playing,
    playbackRate: isFinite(rate) && rate > 0 ? rate : 1,
    createdAt: typeof fields.createdAt === 'number' && fields.createdAt > 0
      ? fields.createdAt
      : now,
    // updatedAt only ever moves forward, so receivers can drop
    // stale broadcasts with a simple <= comparison.
    updatedAt: typeof fields.updatedAt === 'number' && fields.updatedAt > now
      ? fields.updatedAt
      : now,
    hostId: fields.hostId !== undefined ? fields.hostId : null
  };
}

async function handleCreateParty(message, sender) {
  var tabId = sender && sender.tab ? sender.tab.id : message.tabId;
  // Validate the requested code; regenerate on a bad format or a
  // collision with a live room rather than overwriting it.
  var code = isValidRoomCode(message.code)
    ? String(message.code).trim().toUpperCase()
    : null;
  for (var attempt = 0; attempt < 20; attempt++) {
    if (!code) code = generateRoomCode();
    var existing = await getRoomState(code);
    if (!existing || isRoomExpired(existing)) break;
    code = null; // taken by a live room — try another code
  }
  if (!code) return { ok: false, error: 'could-not-allocate-code' };
  var state = makeState({
    code: code,
    videoUrl: message.videoUrl,
    position: message.position,
    playing: message.playing,
    playbackRate: message.playbackRate,
    hostId: tabId !== undefined ? tabId : null
  });
  await saveRoomState(state);
  await setTabRoom(tabId, state.code);
  return { ok: true, state: state };
}

async function handleJoinParty(message, sender) {
  var tabId = sender && sender.tab ? sender.tab.id : message.tabId;
  if (!isValidRoomCode(message.code)) {
    return { ok: false, error: 'invalid-code' };
  }
  var code = String(message.code).trim().toUpperCase();
  var state = await getRoomState(code);
  var expired = !!state && isRoomExpired(state);
  if (!state || expired) {
    // First tab to arrive with this code seeds the room (e.g. from
    // a shared link opened in a fresh browser profile). An expired
    // room is reseeded at the joining tab's current position —
    // never extrapolated from its stale state.
    state = makeState({
      code: code,
      videoUrl: message.videoUrl,
      position: message.position,
      playing: message.playing,
      playbackRate: message.playbackRate,
      hostId: tabId !== undefined ? tabId : null
    });
    await saveRoomState(state);
    await setTabRoom(tabId, code);
    return { ok: true, state: state, expired: expired };
  }
  if (message.videoUrl && !videoUrlsMatch(state.videoUrl, message.videoUrl)) {
    // The room is watching a different video. Refuse sync: do not
    // enrol the tab and do not touch the room; the caller warns
    // the user in the overlay.
    return { ok: true, state: state, videoMismatch: true };
  }
  await setTabRoom(tabId, code);
  return { ok: true, state: state };
}

async function handleSyncState(message, sender) {
  var tabId = sender && sender.tab ? sender.tab.id : message.tabId;
  if (!isValidRoomCode(message.code)) {
    return { ok: false, error: 'invalid-code' };
  }
  var code = String(message.code).trim().toUpperCase();
  var existing = await getRoomState(code);
  if (existing && !isRoomExpired(existing) && message.videoUrl &&
      !videoUrlsMatch(existing.videoUrl, message.videoUrl)) {
    // A tab on a different video must not hijack the room's
    // position or overwrite its videoUrl.
    return { ok: false, error: 'video-mismatch', state: existing };
  }
  var live = existing && !isRoomExpired(existing) ? existing : null;
  var state = makeState({
    code: code,
    videoUrl: message.videoUrl || (live && live.videoUrl) || '',
    position: message.position,
    playing: message.playing,
    playbackRate: message.playbackRate,
    createdAt: live ? live.createdAt : undefined,
    updatedAt: live ? live.updatedAt + 1 : undefined,
    hostId: live ? live.hostId : (tabId !== undefined ? tabId : null)
  });
  await saveRoomState(state);
  await setTabRoom(tabId, code);
  await broadcastSync(state, message.action, tabId);
  return { ok: true, state: state };
}

async function handleGetState(message, sender) {
  var tabId = sender && sender.tab ? sender.tab.id : message.tabId;
  var code = message.code;
  if (!code && tabId !== undefined && tabId !== null) {
    code = await getTabRoom(tabId);
  }
  if (!code) return { ok: true, state: null, code: null };
  var state = await getRoomState(code);
  if (state && isRoomExpired(state)) {
    // Expired rooms are gone, not extrapolated. The caller reseeds
    // at its current position via join-party.
    await deleteRoomState(code);
    return { ok: true, state: null, code: code, expired: true };
  }
  return { ok: true, state: state, code: code };
}

async function handleLeaveParty(message, sender) {
  var tabId = sender && sender.tab ? sender.tab.id : message.tabId;
  var code = message.code || (await getTabRoom(tabId));
  await clearTabRoom(tabId);
  await cleanupRoomIfEmpty(code);
  return { ok: true, code: code || null };
}

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (!message || typeof message.type !== 'string') return false;

  var handler = null;
  switch (message.type) {
    case 'create-party': handler = handleCreateParty; break;
    case 'join-party': handler = handleJoinParty; break;
    case 'sync-state': handler = handleSyncState; break;
    case 'get-state': handler = handleGetState; break;
    case 'leave-party': handler = handleLeaveParty; break;
    case 'get-tab-room':
      handler = async function (msg, sndr) {
        var tabId = sndr && sndr.tab ? sndr.tab.id : msg.tabId;
        return { ok: true, code: await getTabRoom(tabId) };
      };
      break;
    default:
      return false;
  }

  handler(message, sender)
    .then(function (response) { sendResponse(response); })
    .catch(function (err) {
      sendResponse({ ok: false, error: String(err && err.message || err) });
    });
  return true; // keep the message channel open for the async response
});

chrome.tabs.onRemoved.addListener(async function (tabId) {
  var code = await getTabRoom(tabId);
  await clearTabRoom(tabId);
  await cleanupRoomIfEmpty(code);
});
