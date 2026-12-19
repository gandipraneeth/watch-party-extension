/**
 * Watch Party — popup logic.
 *
 * Create: ask the active tab's content script for the video state,
 * generate a room code, register the room with the background
 * worker, and show a shareable invite link (video URL + party/t).
 *
 * Join: accept a pasted invite link or bare room code and navigate
 * the active tab to the party link; the content script there
 * auto-joins and seeks.
 *
 * Enable on this tab: inject lib/party.js + content.js into the
 * active tab via chrome.scripting (activeTab) so generic HTML5
 * video pages work outside YouTube.
 *
 * Cross-browser notes (Chromium MV3 + Firefox MV3):
 *   - Messaging/tab calls use the callback form of chrome.* — it is
 *     supported by both engines (Firefox aliases chrome.* with
 *     callbacks next to its promise-based browser.* namespace).
 *   - scripting.executeScript is feature-detected and driven
 *     through a helper that accepts either a returned promise or a
 *     callback/lastError completion, so a silent no-op return can
 *     never be mistaken for success. The { target: { tabId },
 *     files: [...] } argument shape is supported by both engines.
 */
(function () {
  'use strict';

  var Party = window.Party;

  var els = {};
  ['create-btn', 'copy-btn', 'copy-link-btn', 'leave-btn', 'join-btn',
   'join-input', 'enable-btn', 'share-box', 'share-link', 'share-meta',
   'room-status', 'room-code', 'room-detail', 'status']
    .forEach(function (id) { els[id] = document.getElementById(id); });

  var currentTab = null;
  var currentRoom = null; // { code, state }

  function setStatus(text, kind) {
    els.status.textContent = text || '';
    els.status.className = 'status' + (kind ? ' ' + kind : '');
  }

  function sendRuntime(message) {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage(message, function (response) {
        if (chrome.runtime.lastError) { resolve(null); return; }
        resolve(response || null);
      });
    });
  }

  function sendToTab(tabId, message) {
    return new Promise(function (resolve) {
      chrome.tabs.sendMessage(tabId, message, function (response) {
        if (chrome.runtime.lastError) { resolve(null); return; }
        resolve(response || null);
      });
    });
  }

  function getActiveTab() {
    return new Promise(function (resolve) {
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        resolve(tabs && tabs[0] ? tabs[0] : null);
      });
    });
  }

  function copyText(text) {
    function legacyCopy() {
      // Fallback for contexts where the async clipboard API is
      // missing or rejects (it can in some Firefox/Safari setups):
      // copy from a temporary field holding exactly this text.
      var field = document.createElement('textarea');
      field.value = text;
      field.setAttribute('readonly', '');
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.appendChild(field);
      field.select();
      try { document.execCommand('copy'); } catch (e) { /* best effort */ }
      field.remove();
      return Promise.resolve();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(legacyCopy);
    }
    return legacyCopy();
  }

  // Inject files into a tab. Works whether the engine's
  // scripting.executeScript returns a promise (Chromium MV3,
  // Firefox browser.*) or only reports through a callback +
  // runtime.lastError (Firefox chrome.* alias): whichever signal
  // arrives first settles the promise, and a lastError rejects.
  function executeScriptFiles(tabId, files) {
    return new Promise(function (resolve, reject) {
      var scripting = (typeof chrome !== 'undefined' && chrome.scripting) ||
        (typeof browser !== 'undefined' && browser.scripting) || null;
      if (!scripting || typeof scripting.executeScript !== 'function') {
        reject(new Error('scripting API unavailable'));
        return;
      }
      var settled = false;
      function done(err) {
        if (settled) return;
        settled = true;
        if (err) reject(err); else resolve();
      }
      try {
        var maybePromise = scripting.executeScript(
          { target: { tabId: tabId }, files: files },
          function () {
            var err = (typeof chrome !== 'undefined' && chrome.runtime &&
              chrome.runtime.lastError) || null;
            done(err ? new Error(err.message || 'executeScript failed') : null);
          }
        );
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(function () { done(null); }, done);
        }
      } catch (e) {
        done(e);
      }
    });
  }

  function inviteLinkFor(state) {
    var base = (state && state.videoUrl) || (currentTab && currentTab.url) || '';
    var position = state
      ? Party.expectedPosition(state.position, state.updatedAt, Date.now(), state.playing, state.playbackRate)
      : 0;
    return Party.buildPartyLink(base, state.code, position);
  }

  function renderRoom() {
    if (!currentRoom || !currentRoom.state) {
      els['room-status'].hidden = true;
      return;
    }
    var state = currentRoom.state;
    els['room-status'].hidden = false;
    els['room-code'].textContent = state.code;
    var position = Party.expectedPosition(
      state.position, state.updatedAt, Date.now(), state.playing, state.playbackRate);
    els['room-detail'].textContent =
      (state.playing ? 'Playing' : 'Paused') + ' at ' +
      Party.formatTimestamp(position) +
      (state.videoUrl ? ' · ' + state.videoUrl : '');
  }

  async function refreshRoom() {
    if (!currentTab) return;
    var response = await sendRuntime({ type: 'get-state', tabId: currentTab.id });
    if (response && response.state) {
      currentRoom = { code: response.state.code, state: response.state };
      var link = inviteLinkFor(response.state);
      els['share-link'].value = link;
      els['share-box'].hidden = false;
      els['share-meta'].textContent =
        'Room ' + response.state.code + ' · starts at ' +
        Party.formatTimestamp(Party.expectedPosition(
          response.state.position, response.state.updatedAt, Date.now(), response.state.playing, response.state.playbackRate)) +
        ' · live sync works in this browser; the link shares the starting moment';
    } else {
      currentRoom = null;
    }
    renderRoom();
  }

  async function onCreate() {
    if (!currentTab) { setStatus('No active tab found.', 'error'); return; }
    els['create-btn'].disabled = true;
    try {
      var tabResponse = await sendToTab(currentTab.id, { type: 'get-video-state' });
      var video = tabResponse && tabResponse.video;
      var position = video ? video.position : 0;
      var playing = video ? video.playing : false;

      var response = await sendRuntime({
        type: 'create-party',
        code: Party.generateRoomCode(),
        videoUrl: currentTab.url,
        position: position,
        playing: playing,
        tabId: currentTab.id
      });
      if (!response || !response.state) {
        setStatus('Could not create the party. Try again.', 'error');
        return;
      }
      // The background regenerates the code on a collision, so
      // adopt the code it actually created.
      var code = response.state.code;

      currentRoom = { code: code, state: response.state };
      var link = Party.buildPartyLink(currentTab.url, code, position);
      els['share-link'].value = link;
      els['share-box'].hidden = false;
      els['share-meta'].textContent =
        'Room ' + code + ' · starts at ' + Party.formatTimestamp(position) +
        (video ? '' : ' · (no video detected yet — the link still works)');
      renderRoom();

      await sendToTab(currentTab.id, {
        type: 'party-joined', code: code, state: response.state
      });
      setStatus('Party created — share the invite link!', 'success');
    } finally {
      els['create-btn'].disabled = false;
    }
  }

  async function onJoin() {
    var raw = els['join-input'].value.trim();
    if (!raw) { setStatus('Paste an invite link or room code first.', 'error'); return; }
    if (!currentTab) { setStatus('No active tab found.', 'error'); return; }

    var parsed = Party.parsePartyLink(raw);
    var targetUrl;

    if (parsed && /^https?:\/\//i.test(raw)) {
      // Full invite link: navigate straight to it (normalised).
      targetUrl = Party.buildPartyLink(raw, parsed.code, parsed.seconds);
    } else if (Party.isValidRoomCode(raw) || (parsed && parsed.code)) {
      // Bare code: attach it to the current tab's video at its
      // current position (or the link's timestamp if one was given).
      var code = Party.normalizeRoomCode(parsed ? parsed.code : raw);
      var tabResponse = await sendToTab(currentTab.id, { type: 'get-video-state' });
      var position = parsed && parsed.seconds !== null
        ? parsed.seconds
        : (tabResponse && tabResponse.video ? tabResponse.video.position : 0);
      targetUrl = Party.buildPartyLink(currentTab.url, code, position);
    } else {
      setStatus('That does not look like a Watch Party link or code.', 'error');
      return;
    }

    setStatus('Joining party…');
    var isYouTube = /^https:\/\/([^/]*\.)?youtube\.com\//i.test(targetUrl) ||
      /^https:\/\/youtu\.be\//i.test(targetUrl);
    chrome.tabs.update(currentTab.id, { url: targetUrl }, function () {
      if (chrome.runtime.lastError) {
        setStatus('Could not open the invite link.', 'error');
        return;
      }
      // Auto-join on load only happens on YouTube, where the
      // content script runs automatically. Elsewhere the page
      // opens at the shared moment and sync starts once the user
      // clicks "Enable on this tab".
      setStatus(isYouTube
        ? 'Opening the party — the video will sync on load.'
        : 'Opening the link at the shared moment — then click "Enable on this tab" to sync.', 'success');
      window.close();
    });
  }

  async function onLeave() {
    if (!currentTab) return;
    await sendRuntime({ type: 'leave-party', tabId: currentTab.id });
    await sendToTab(currentTab.id, { type: 'party-left' });
    currentRoom = null;
    els['share-box'].hidden = true;
    renderRoom();
    setStatus('You left the party.');
  }

  async function onEnableOnTab() {
    if (!currentTab) { setStatus('No active tab found.', 'error'); return; }
    els['enable-btn'].disabled = true;
    try {
      await executeScriptFiles(currentTab.id, ['lib/party.js', 'content.js']);
      setStatus('Watch Party is enabled on this tab — look for the overlay.', 'success');
    } catch (e) {
      setStatus('Could not enable here. Browsers block extensions on internal pages (e.g. chrome:// or about: pages) and on some protected sites.', 'error');
    } finally {
      els['enable-btn'].disabled = false;
    }
  }

  els['create-btn'].addEventListener('click', onCreate);
  els['join-btn'].addEventListener('click', onJoin);
  els['leave-btn'].addEventListener('click', onLeave);
  els['enable-btn'].addEventListener('click', onEnableOnTab);
  els['copy-btn'].addEventListener('click', function () {
    copyText(els['share-link'].value).then(function () {
      setStatus('Invite link copied.', 'success');
    });
  });
  els['copy-link-btn'].addEventListener('click', function () {
    if (!currentRoom) return;
    copyText(inviteLinkFor(currentRoom.state)).then(function () {
      setStatus('Invite link copied.', 'success');
    });
  });
  els['join-input'].addEventListener('keydown', function (event) {
    if (event.key === 'Enter') onJoin();
  });

  getActiveTab().then(function (tab) {
    currentTab = tab;
    refreshRoom();
  });
})();
