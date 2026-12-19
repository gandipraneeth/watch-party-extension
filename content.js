/**
 * Watch Party — content script.
 *
 * Runs automatically on YouTube (see manifest.json) and can be
 * injected into any other HTML5-video page from the popup's
 * "Enable on this tab" button (activeTab + scripting).
 *
 * Responsibilities:
 *   - find the page's <video> (YouTube's html5-main-video first)
 *   - auto-join when the URL carries ?party=CODE&t=SECONDS
 *   - apply remote play / pause / seek without echo loops
 *   - report local play / pause / seek to the background worker
 *   - drift-check every 5s and resync when off by more than 2s
 *   - show a small overlay (shadow DOM, bottom-right) with the
 *     room code, Sync now, Play/Pause for everyone, and Leave
 */
(function () {
  'use strict';

  if (window.__watchPartyInjected) return;
  window.__watchPartyInjected = true;

  var Party = window.Party;
  if (!Party) return; // lib/party.js must load first

  var DRIFT_CHECK_MS = 5000;
  var REPORT_DEBOUNCE_MS = 300;
  var ECHO_GUARD_MS = 1200; // ignore local events right after applying remote state

  var roomCode = null;
  var video = null;
  var overlayHost = null;
  var overlayEls = {};
  var suppressLocalEventsUntil = 0;
  var reportTimer = null;
  var driftTimer = null;
  var lastKnownState = null;

  /* ---------------- video discovery ---------------- */

  function findVideo() {
    return document.querySelector('video.html5-main-video') ||
           document.querySelector('video');
  }

  function waitForVideo(callback) {
    var found = findVideo();
    if (found) { callback(found); return; }
    var observer = new MutationObserver(function () {
      var v = findVideo();
      if (v) {
        observer.disconnect();
        callback(v);
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    // Give up quietly after 30s — the page may simply have no video.
    setTimeout(function () { observer.disconnect(); }, 30000);
  }

  function videoState() {
    if (!video) return null;
    return {
      url: location.href,
      title: document.title,
      position: video.currentTime || 0,
      playing: !video.paused && !video.ended,
      duration: isFinite(video.duration) ? video.duration : null
    };
  }

  /* ---------------- applying remote state ---------------- */

  function applyState(state, opts) {
    if (!video || !state) return;
    opts = opts || {};
    lastKnownState = state;
    suppressLocalEventsUntil = Date.now() + ECHO_GUARD_MS;

    var target = Party.expectedPosition(
      state.position, state.updatedAt, Date.now(), state.playing);
    target = Party.clampSeek(target, video.duration);

    var drift = Math.abs((video.currentTime || 0) - target);
    if (opts.forceSeek || Party.shouldResync(drift)) {
      try { video.currentTime = target; } catch (e) { /* not seekable yet */ }
    }
    if (state.playing && video.paused) {
      var p = video.play();
      if (p && p.catch) p.catch(function () { /* autoplay blocked; user can press play */ });
    } else if (!state.playing && !video.paused) {
      video.pause();
    }
    renderOverlay();
  }

  /* ---------------- reporting local state ---------------- */

  function reportLocalState(action) {
    if (!roomCode || !video) return;
    if (Date.now() < suppressLocalEventsUntil) return; // echo of a remote change
    clearTimeout(reportTimer);
    reportTimer = setTimeout(function () {
      if (!roomCode || !video) return;
      if (Date.now() < suppressLocalEventsUntil) return;
      chrome.runtime.sendMessage({
        type: 'sync-state',
        code: roomCode,
        position: video.currentTime || 0,
        playing: !video.paused && !video.ended,
        videoUrl: location.href,
        action: action || 'sync'
      }, function (response) {
        if (response && response.state) lastKnownState = response.state;
        renderOverlay();
      });
    }, REPORT_DEBOUNCE_MS);
  }

  function bindVideoEvents() {
    if (!video || video.__watchPartyBound) return;
    video.__watchPartyBound = true;
    video.addEventListener('play', function () { reportLocalState('play'); });
    video.addEventListener('pause', function () { reportLocalState('pause'); });
    video.addEventListener('seeked', function () { reportLocalState('seek'); });
  }

  /* ---------------- drift correction ---------------- */

  function startDriftChecks() {
    stopDriftChecks();
    driftTimer = setInterval(function () {
      if (!roomCode || !video) return;
      chrome.runtime.sendMessage({ type: 'get-state', code: roomCode }, function (response) {
        if (!response || !response.state || !video) return;
        var state = response.state;
        lastKnownState = state;
        var drift = Party.computeDrift(
          video.currentTime || 0, state.position, state.updatedAt, Date.now(), state.playing);
        if (Party.shouldResync(drift)) {
          applyState(state, { forceSeek: true });
        } else if (state.playing === video.paused) {
          // Play/pause fell out of step even though position is close.
          applyState(state, {});
        }
      });
    }, DRIFT_CHECK_MS);
  }

  function stopDriftChecks() {
    if (driftTimer) { clearInterval(driftTimer); driftTimer = null; }
  }

  /* ---------------- room membership ---------------- */

  function joinRoom(code, seedPosition, seedPlaying) {
    roomCode = Party.normalizeRoomCode(code);
    chrome.runtime.sendMessage({
      type: 'join-party',
      code: roomCode,
      videoUrl: location.href,
      position: typeof seedPosition === 'number' ? seedPosition : (video ? video.currentTime || 0 : 0),
      playing: typeof seedPlaying === 'boolean' ? seedPlaying : (video ? !video.paused : false)
    }, function (response) {
      if (response && response.state) {
        // Seek to where the room is now — the shared link's t=
        // plus however long the room has been playing since.
        applyState(response.state, { forceSeek: true });
      }
      renderOverlay();
      startDriftChecks();
    });
  }

  function leaveRoom() {
    var code = roomCode;
    roomCode = null;
    lastKnownState = null;
    stopDriftChecks();
    chrome.runtime.sendMessage({ type: 'leave-party', code: code }, function () {
      renderOverlay();
    });
    renderOverlay();
  }

  function createRoomHere() {
    if (!video) return;
    var code = Party.generateRoomCode();
    var position = video.currentTime || 0;
    chrome.runtime.sendMessage({
      type: 'create-party',
      code: code,
      videoUrl: location.href,
      position: position,
      playing: !video.paused && !video.ended
    }, function (response) {
      if (response && response.state) {
        roomCode = code;
        lastKnownState = response.state;
        // Put the party params in the address bar so the URL is shareable.
        try {
          history.replaceState(null, '', Party.buildPartyLink(location.href, code, position));
        } catch (e) { /* history may be restricted; overlay still shows the code */ }
        renderOverlay();
        startDriftChecks();
      }
    });
  }

  /* ---------------- overlay (shadow DOM) ---------------- */

  function ensureOverlay() {
    if (overlayHost) return;
    overlayHost = document.createElement('div');
    overlayHost.id = 'watch-party-overlay-host';
    // Positioned against the viewport with safe-area insets so the
    // card stays fully on-screen on phones (notches, home bars)
    // and can never push the page sideways.
    overlayHost.style.cssText =
      'position:fixed;' +
      'right:max(12px, env(safe-area-inset-right, 0px));' +
      'bottom:max(12px, env(safe-area-inset-bottom, 0px));' +
      'max-width:calc(100vw - 24px);' +
      'z-index:2147483647;';
    var shadow = overlayHost.attachShadow({ mode: 'open' });

    // Fully self-contained styles: :host resets every inherited
    // property the page could leak in (font, size, line-height,
    // colour, text alignment), then each element sets what it
    // needs. No page CSS is relied on or affected.
    var style = document.createElement('style');
    style.textContent = [
      ':host { all: initial; display: block;',
      '  font-family: system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;',
      '  font-size: 14px; line-height: 1.45; color: #f3f0ff; text-align: left;',
      '  -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }',
      '* { box-sizing: border-box; margin: 0; padding: 0; }',
      '.card { background: rgba(24, 18, 43, 0.94); color: #f3f0ff;',
      '  border: 1px solid rgba(167, 139, 250, 0.45); border-radius: 14px;',
      '  padding: 12px 14px; width: min(260px, calc(100vw - 24px));',
      '  max-width: calc(100vw - 24px); box-shadow: 0 10px 30px rgba(0,0,0,0.45);',
      '  -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);',
      '  overflow-wrap: anywhere; }',
      '.title { font-size: 12px; font-weight: 700; letter-spacing: 0.08em;',
      '  text-transform: uppercase; color: #c4b5fd; overflow-wrap: anywhere; }',
      '.code { font-size: 22px; font-weight: 800; letter-spacing: 0.18em;',
      '  margin: 4px 0 2px; overflow-wrap: anywhere; }',
      '.status { font-size: 12px; color: #d6d0f5; margin-bottom: 10px;',
      '  overflow-wrap: anywhere; }',
      '.row { display: flex; gap: 6px; flex-wrap: wrap; }',
      'button { flex: 1 1 72px; min-width: 44px; min-height: 44px; border: 0;',
      '  border-radius: 9px; padding: 10px 8px; font: inherit; font-size: 13px;',
      '  font-weight: 600; line-height: 1.25; cursor: pointer; background: #7c3aed;',
      '  color: #fff; white-space: normal; overflow-wrap: anywhere;',
      '  touch-action: manipulation; -webkit-tap-highlight-color: transparent; }',
      'button:hover { background: #8b5cf6; }',
      'button:focus-visible { outline: 2px solid #c4b5fd; outline-offset: 2px; }',
      'button.secondary { background: rgba(255,255,255,0.12); color: #f3f0ff; }',
      'button.secondary:hover { background: rgba(255,255,255,0.2); }',
      '.start { flex: 1 1 auto; }',
      // Phones and narrow windows: full-width stacked buttons give
      // the largest thumb targets and leave no room for overflow.
      '@media (max-width: 480px) {',
      '  .card { width: min(280px, calc(100vw - 24px)); padding: 12px; }',
      '  .code { font-size: 20px; letter-spacing: 0.12em; }',
      '  .row { flex-direction: column; }',
      '  button { flex: 1 1 auto; width: 100%; }',
      '}'
    ].join('\n');
    shadow.appendChild(style);

    var card = document.createElement('div');
    card.className = 'card';
    card.innerHTML =
      '<div class="title">Watch Party</div>' +
      '<div class="code" data-el="code"></div>' +
      '<div class="status" data-el="status"></div>' +
      '<div class="row" data-el="room-actions">' +
      '  <button type="button" data-el="sync">Sync now</button>' +
      '  <button type="button" data-el="toggle">Play for everyone</button>' +
      '  <button type="button" data-el="leave" class="secondary">Leave</button>' +
      '</div>' +
      '<div class="row" data-el="start-actions">' +
      '  <button type="button" data-el="start" class="start">Start a watch party</button>' +
      '</div>';
    shadow.appendChild(card);

    ['code', 'status', 'sync', 'toggle', 'leave', 'start', 'room-actions', 'start-actions']
      .forEach(function (name) {
        overlayEls[name] = card.querySelector('[data-el="' + name + '"]');
      });

    overlayEls.sync.addEventListener('click', function () {
      if (!roomCode) return;
      chrome.runtime.sendMessage({ type: 'get-state', code: roomCode }, function (response) {
        if (response && response.state) applyState(response.state, { forceSeek: true });
      });
    });
    overlayEls.toggle.addEventListener('click', function () {
      if (!roomCode || !video) return;
      // Toggle locally first, then tell the room (bypassing the
      // debounce/echo guard so everyone follows immediately).
      suppressLocalEventsUntil = 0;
      if (video.paused) { video.play(); } else { video.pause(); }
      chrome.runtime.sendMessage({
        type: 'sync-state',
        code: roomCode,
        position: video.currentTime || 0,
        playing: !video.paused,
        videoUrl: location.href,
        action: video.paused ? 'pause' : 'play'
      }, function (response) {
        if (response && response.state) lastKnownState = response.state;
        renderOverlay();
      });
    });
    overlayEls.leave.addEventListener('click', leaveRoom);
    overlayEls.start.addEventListener('click', createRoomHere);

    document.documentElement.appendChild(overlayHost);
  }

  function renderOverlay() {
    ensureOverlay();
    var inRoom = !!roomCode;
    overlayEls['room-actions'].style.display = inRoom ? 'flex' : 'none';
    overlayEls['start-actions'].style.display = inRoom ? 'none' : 'flex';
    overlayEls.code.style.display = inRoom ? 'block' : 'none';
    if (inRoom) {
      overlayEls.code.textContent = roomCode;
      var state = lastKnownState;
      var position = video ? video.currentTime || 0 : (state ? state.position : 0);
      var playing = video ? !video.paused : (state ? state.playing : false);
      overlayEls.status.textContent =
        (playing ? 'Playing' : 'Paused') + ' · ' + Party.formatTimestamp(position) +
        ' — share the link from the popup';
      overlayEls.toggle.textContent = playing ? 'Pause for everyone' : 'Play for everyone';
    } else {
      overlayEls.status.textContent = video
        ? 'Sync this video across your tabs.'
        : 'No video found on this page yet.';
    }
  }

  /* ---------------- messages ---------------- */

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message || typeof message.type !== 'string') return false;

    if (message.type === 'party-sync') {
      // Remote play/pause/seek from another tab in the room.
      if (message.state && message.state.code === roomCode) {
        applyState(message.state, { forceSeek: message.action === 'seek' });
      }
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'get-video-state') {
      sendResponse({ ok: !!video, video: videoState(), code: roomCode });
      return false;
    }

    if (message.type === 'party-joined') {
      // Popup created/joined a room for this tab.
      roomCode = Party.normalizeRoomCode(message.code);
      if (message.state) applyState(message.state, { forceSeek: true });
      renderOverlay();
      startDriftChecks();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'party-left') {
      roomCode = null;
      lastKnownState = null;
      stopDriftChecks();
      renderOverlay();
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  /* ---------------- boot ---------------- */

  waitForVideo(function (v) {
    video = v;
    bindVideoEvents();
    // YouTube swaps <video> elements on SPA navigation; rebind if needed.
    setInterval(function () {
      var current = findVideo();
      if (current && current !== video) {
        video = current;
        bindVideoEvents();
        if (roomCode && lastKnownState) applyState(lastKnownState, { forceSeek: true });
        renderOverlay();
      }
    }, 2000);

    var fromLink = Party.parsePartyLink(location.href);
    if (fromLink) {
      joinRoom(fromLink.code,
        fromLink.seconds === null ? undefined : fromLink.seconds,
        true);
    } else {
      // Maybe this tab already belongs to a room (e.g. after reload).
      chrome.runtime.sendMessage({ type: 'get-state' }, function (response) {
        if (response && response.state) {
          roomCode = response.state.code;
          applyState(response.state, { forceSeek: true });
          startDriftChecks();
        }
        renderOverlay();
      });
    }
    renderOverlay();
  });
})();
