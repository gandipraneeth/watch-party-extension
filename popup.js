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
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    els['share-link'].select();
    document.execCommand('copy');
    return Promise.resolve();
  }

  function inviteLinkFor(state) {
    var base = (state && state.videoUrl) || (currentTab && currentTab.url) || '';
    var position = state
      ? Party.expectedPosition(state.position, state.updatedAt, Date.now(), state.playing)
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
      state.position, state.updatedAt, Date.now(), state.playing);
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
          response.state.position, response.state.updatedAt, Date.now(), response.state.playing));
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
      var code = Party.generateRoomCode();

      var response = await sendRuntime({
        type: 'create-party',
        code: code,
        videoUrl: currentTab.url,
        position: position,
        playing: playing,
        tabId: currentTab.id
      });
      if (!response || !response.state) {
        setStatus('Could not create the party. Try again.', 'error');
        return;
      }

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
    chrome.tabs.update(currentTab.id, { url: targetUrl }, function () {
      if (chrome.runtime.lastError) {
        setStatus('Could not open the invite link.', 'error');
        return;
      }
      setStatus('Opening the party — the video will sync on load.', 'success');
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
      await chrome.scripting.executeScript({
        target: { tabId: currentTab.id },
        files: ['lib/party.js', 'content.js']
      });
      setStatus('Watch Party is enabled on this tab — look for the overlay.', 'success');
    } catch (e) {
      setStatus('Could not enable here. Chrome blocks extensions on some pages (e.g. chrome:// pages).', 'error');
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
