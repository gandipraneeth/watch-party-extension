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
 *   { code, videoUrl, position, playing, updatedAt, hostId }
 *
 * `position` is the playback position (seconds) at wall-clock
 * `updatedAt` (ms epoch). Readers extrapolate the "current"
 * position with Party.expectedPosition / computeDrift.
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
  return {
    code: String(fields.code || '').trim().toUpperCase(),
    videoUrl: fields.videoUrl || '',
    position: typeof fields.position === 'number' && isFinite(fields.position)
      ? Math.max(0, fields.position)
      : 0,
    playing: !!fields.playing,
    updatedAt: Date.now(),
    hostId: fields.hostId !== undefined ? fields.hostId : null
  };
}

async function handleCreateParty(message, sender) {
  var tabId = sender && sender.tab ? sender.tab.id : message.tabId;
  var state = makeState({
    code: message.code,
    videoUrl: message.videoUrl,
    position: message.position,
    playing: message.playing,
    hostId: tabId !== undefined ? tabId : null
  });
  await saveRoomState(state);
  await setTabRoom(tabId, state.code);
  return { ok: true, state: state };
}

async function handleJoinParty(message, sender) {
  var tabId = sender && sender.tab ? sender.tab.id : message.tabId;
  var code = String(message.code || '').trim().toUpperCase();
  var state = await getRoomState(code);
  if (!state) {
    // First tab to arrive with this code seeds the room (e.g. from
    // a shared link opened in a fresh browser profile).
    state = makeState({
      code: code,
      videoUrl: message.videoUrl,
      position: message.position,
      playing: message.playing,
      hostId: tabId !== undefined ? tabId : null
    });
    await saveRoomState(state);
  }
  await setTabRoom(tabId, code);
  return { ok: true, state: state };
}

async function handleSyncState(message, sender) {
  var tabId = sender && sender.tab ? sender.tab.id : message.tabId;
  var code = String(message.code || '').trim().toUpperCase();
  var existing = await getRoomState(code);
  var state = makeState({
    code: code,
    videoUrl: message.videoUrl || (existing && existing.videoUrl) || '',
    position: message.position,
    playing: message.playing,
    hostId: existing ? existing.hostId : (tabId !== undefined ? tabId : null)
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
