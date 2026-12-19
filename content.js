/**
 * Watch Party — content script.
 *
 * Runs automatically on YouTube (see manifest.json) and can be
 * injected into any other HTML5-video page from the popup's
 * "Enable on this tab" button (activeTab + scripting).
 *
 * Responsibilities:
 *   - find the page's <video> (YouTube's html5-main-video first)
 *     and keep watching for it across SPA navigations
 *   - auto-join when the URL carries ?party=CODE&t=SECONDS
 *   - apply remote play / pause / seek / rate without echo loops,
 *     ignoring stale broadcasts (updatedAt <= last applied);
 *     local events inside the post-apply guard window are only
 *     suppressed when they echo the applied state — a genuine
 *     user action in that window reports immediately
 *   - report local play / pause / seek / rate to the background
 *   - drift-check every 5s and resync when off by more than 2s,
 *     pausing extrapolation while buffering or during ads; a
 *     divergence that looks like user intent (playing flip or
 *     seek-like jump) is reported instead of reverted
 *   - isolate ads: never broadcast ad positions, never apply
 *     seeks while an ad is showing
 *   - refuse sync (with an overlay warning) when the room is
 *     watching a different video than this page
 *   - show a small overlay (shadow DOM, bottom-right) with the
 *     room code, Sync now, Play/Pause for everyone, and Leave;
 *     the overlay moves into the fullscreen element so it stays
 *     visible in fullscreen
 */
(function () {
  'use strict';

  if (window.__watchPartyInjected) return;
  window.__watchPartyInjected = true;

  var Party = window.Party;
  if (!Party) return; // lib/party.js must load first

  var DRIFT_CHECK_MS = 5000;
  var REPORT_DEBOUNCE_MS = 300;
  var ECHO_GUARD_MS = 1200; // window after applying remote state where local events are echo-checked
  var VIDEO_POLL_MS = 1000;

  var roomCode = null;
  var video = null;
  var overlayHost = null;
  var overlayEls = {};
  var suppressLocalEventsUntil = 0;
  var reportTimer = null;
  var driftTimer = null;
  var guardRecheckTimer = null;
  var lastAppliedSnapshot = null; // {position, playing, playbackRate, appliedAt, autoplayBlocked}
  var driftSample = null; // local state at the previous drift tick; null when an apply/report/stall intervened
  var pendingLocalReport = null; // {at} while our latest local action is not yet reflected in the room state
  var lastKnownState = null;
  var lastAppliedUpdatedAt = 0;
  var currentVideoKey = '';
  var buffering = false;
  var pendingState = null; // remote state deferred until buffering ends
  var videoMismatch = false;
  var statusNote = ''; // transient overlay note (e.g. room reseeded)

  // Single source of truth for overlay visibility; renderOverlay()
  // derives every display property from state, so show/hide calls
  // are idempotent and can never race each other.
  var uiState = { visible: false };

  function setOverlayVisible(visible) {
    uiState.visible = !!visible;
    renderOverlay();
  }

  /* ---------------- video discovery & SPA navigation ---------------- */

  function findVideo() {
    return document.querySelector('video.html5-main-video') ||
           document.querySelector('video');
  }

  function pageVideoKey() {
    return Party.videoKeyFromUrl(location.href);
  }

  function isAdShowing() {
    var player = (video && video.closest && video.closest('.html5-video-player')) ||
                 document.querySelector('#movie_player, .html5-video-player');
    if (player && Party.hasAdClass(player.className)) return true;
    return !!document.querySelector('.ad-showing');
  }

  function onVideoElementChanged(next) {
    video = next;
    buffering = false;
    pendingState = null;
    driftSample = null; // new element: no local trajectory carries over
    bindVideoEvents();
    setOverlayVisible(!!video);
    if (roomCode && lastKnownState && !videoMismatch) {
      // Same video, new element (player rebuild): drift-gated
      // re-apply only — never force-seek a stale position.
      applyState(lastKnownState, {});
    }
    renderOverlay();
  }

  function onPageVideoChanged() {
    // SPA navigation to a different video (or away from video
    // pages): leave the old room state behind and re-seed from
    // the new page. The old room's position is never applied here.
    var oldCode = roomCode;
    roomCode = null;
    lastKnownState = null;
    lastAppliedUpdatedAt = 0;
    videoMismatch = false;
    pendingState = null;
    statusNote = '';
    resetSyncTracking();
    stopDriftChecks();
    if (oldCode) {
      chrome.runtime.sendMessage({ type: 'leave-party', code: oldCode }, function () {
        void (chrome.runtime && chrome.runtime.lastError);
      });
    }
    bootRoomForPage();
    renderOverlay();
  }

  function checkVideoAndPage() {
    var key = pageVideoKey();
    if (key !== currentVideoKey) {
      currentVideoKey = key;
      onPageVideoChanged();
    }
    var current = findVideo();
    if (current !== video) {
      onVideoElementChanged(current);
    }
  }

  function startVideoWatch() {
    currentVideoKey = pageVideoKey();
    // Persistent observer + poll: SPA pages may add the <video>
    // long after load, and YouTube swaps players without a page
    // reload. Neither watcher ever gives up.
    var observer = new MutationObserver(function () { checkVideoAndPage(); });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setInterval(checkVideoAndPage, VIDEO_POLL_MS);
    document.addEventListener('yt-navigate-finish', checkVideoAndPage);
    document.addEventListener('yt-page-data-updated', checkVideoAndPage);
    window.addEventListener('popstate', checkVideoAndPage);
    checkVideoAndPage();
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

    if (!opts.resetGuard && Party.isStaleBroadcast(state.updatedAt, lastAppliedUpdatedAt)) {
      return; // delayed/duplicate broadcast — never rewind playback
    }
    if (!Party.videoUrlsMatch(state.videoUrl, location.href)) {
      videoMismatch = true;
      renderOverlay();
      return;
    }
    videoMismatch = false;
    lastKnownState = state;

    if (isAdShowing()) {
      // Ads are isolated: don't seek or play/pause the ad. The
      // drift check resyncs once the ad ends.
      renderOverlay();
      return;
    }
    if (buffering && !opts.forceSeek) {
      // Seeking mid-buffer fights the player's own recovery;
      // apply as soon as playback resumes.
      pendingState = state;
      renderOverlay();
      return;
    }

    lastAppliedUpdatedAt = state.updatedAt;
    suppressLocalEventsUntil = Date.now() + ECHO_GUARD_MS;

    var roomRate = typeof state.playbackRate === 'number' && state.playbackRate > 0
      ? state.playbackRate : 1;
    if (Math.abs((video.playbackRate || 1) - roomRate) > 0.01) {
      try { video.playbackRate = roomRate; } catch (e) { /* rate not settable yet */ }
    }

    var target = Party.expectedPosition(
      state.position, state.updatedAt, Date.now(), state.playing, roomRate);
    target = Party.clampSeek(target, video.duration);

    var drift = Math.abs((video.currentTime || 0) - target);
    var seeked = !!(opts.forceSeek || Party.shouldResync(drift));
    if (seeked) {
      try { video.currentTime = target; } catch (e) { /* not seekable yet */ }
    }
    // Record exactly what this apply enforced locally, so local
    // events in the guard window can be judged echo-vs-genuine
    // against it (Party.decideLocalEvent). Position is read back
    // after the seek attempt: the target when seeking, the
    // untouched position when no seek was needed.
    var snapshot = {
      position: video.currentTime || 0,
      playing: !!state.playing,
      playbackRate: roomRate,
      appliedAt: Date.now(),
      autoplayBlocked: false
    };
    lastAppliedSnapshot = snapshot;
    driftSample = null; // an apply intervenes: no local trajectory to infer from
    clearTimeout(guardRecheckTimer);
    guardRecheckTimer = setTimeout(function () {
      recheckAfterGuard(snapshot);
    }, ECHO_GUARD_MS + 50);
    if (state.playing && video.paused) {
      var p = video.play();
      if (p && p.catch) p.catch(function () {
        // Autoplay blocked; user can press play. The resulting
        // local pause is not user intent and must not be reported.
        if (lastAppliedSnapshot === snapshot) snapshot.autoplayBlocked = true;
      });
    } else if (!state.playing && !video.paused) {
      video.pause();
    }
    renderOverlay();
  }

  /* ---------------- reporting local state ---------------- */

  function localSnapshot() {
    return {
      position: video ? video.currentTime || 0 : 0,
      playing: video ? !video.paused && !video.ended : false,
      playbackRate: video ? video.playbackRate || 1 : 1,
      seeking: video ? !!video.seeking : false
    };
  }

  function adoptLocalStateAsKnown() {
    // Optimistically treat our own action as the room state so
    // drift checks cannot revert it before the background has
    // stored and echoed it back.
    var local = localSnapshot();
    lastKnownState = {
      code: roomCode,
      position: local.position,
      playing: local.playing,
      playbackRate: local.playbackRate,
      videoUrl: location.href,
      updatedAt: Date.now()
    };
    pendingLocalReport = { at: Date.now() };
    driftSample = null;
  }

  function sendSyncState(action) {
    chrome.runtime.sendMessage({
      type: 'sync-state',
      code: roomCode,
      position: video.currentTime || 0,
      playing: !video.paused && !video.ended,
      playbackRate: video.playbackRate || 1,
      videoUrl: location.href,
      action: action || 'sync'
    }, function (response) {
      pendingLocalReport = null;
      if (response && response.state) {
        lastKnownState = response.state;
        lastAppliedUpdatedAt = response.state.updatedAt;
        lastAppliedSnapshot = {
          position: response.state.position,
          playing: !!response.state.playing,
          playbackRate: response.state.playbackRate || 1,
          appliedAt: Date.now(),
          autoplayBlocked: false
        };
      }
      renderOverlay();
    });
  }

  function reportLocalState(action) {
    if (!roomCode || !video || videoMismatch) return;
    if (isAdShowing()) return; // never broadcast ad positions
    var decision = Party.decideLocalEvent(
      lastAppliedSnapshot, localSnapshot(), Date.now(), suppressLocalEventsUntil);
    if (decision === 'suppress') return; // mere echo of the applied remote state
    // Genuine user action (possibly inside the guard window):
    // report it now, and clear the guard so follow-on events
    // (e.g. seeked landing after a play) report too.
    suppressLocalEventsUntil = 0;
    clearTimeout(guardRecheckTimer);
    guardRecheckTimer = null;
    adoptLocalStateAsKnown();
    clearTimeout(reportTimer);
    reportTimer = setTimeout(function () {
      if (!roomCode || !video || videoMismatch) return;
      if (isAdShowing()) return;
      // A newer remote apply may have landed during the debounce:
      // re-judge, and only suppress if the current state now
      // echoes that apply.
      var recheck = Party.decideLocalEvent(
        lastAppliedSnapshot, localSnapshot(), Date.now(), suppressLocalEventsUntil);
      if (recheck === 'suppress') {
        pendingLocalReport = null;
        return;
      }
      sendSyncState(action);
    }, REPORT_DEBOUNCE_MS);
  }

  function recheckAfterGuard(snapshot) {
    // Safety net at guard expiry: if the local state diverged
    // from what was applied in a way that indicates user intent
    // (playing flip, rate change, seek-like position jump),
    // report it instead of letting the drift check revert it.
    guardRecheckTimer = null;
    if (!roomCode || !video || videoMismatch) return;
    if (snapshot !== lastAppliedSnapshot) return; // superseded by a newer apply
    if (isAdShowing() || buffering) return; // ad/pendingState paths resync later
    if (Party.isUserIntentDivergence(snapshot, localSnapshot(), Date.now())) {
      reportLocalState('sync');
    }
  }

  function updateDriftSample() {
    if (!video) { driftSample = null; return; }
    var local = localSnapshot();
    driftSample = {
      position: local.position,
      playing: local.playing,
      playbackRate: local.playbackRate,
      at: Date.now()
    };
  }

  function resetSyncTracking() {
    lastAppliedSnapshot = null;
    driftSample = null;
    pendingLocalReport = null;
    suppressLocalEventsUntil = 0;
    clearTimeout(guardRecheckTimer);
    guardRecheckTimer = null;
    clearTimeout(reportTimer);
    reportTimer = null;
  }

  function bindVideoEvents() {
    if (!video || video.__watchPartyBound) return;
    video.__watchPartyBound = true;
    video.addEventListener('play', function () { reportLocalState('play'); });
    video.addEventListener('pause', function () { reportLocalState('pause'); });
    video.addEventListener('seeked', function () { reportLocalState('seek'); });
    video.addEventListener('ended', function () { reportLocalState('pause'); });
    video.addEventListener('ratechange', function () { reportLocalState('rate'); });
    video.addEventListener('waiting', function () {
      buffering = true;
      driftSample = null; // a stall breaks the local trajectory; never read it as a seek jump
    });
    function onBufferingEnd() {
      buffering = false;
      driftSample = null;
      if (pendingState) {
        var state = pendingState;
        pendingState = null;
        applyState(state, {});
      }
    }
    video.addEventListener('playing', onBufferingEnd);
    video.addEventListener('canplay', onBufferingEnd);
  }

  /* ---------------- drift correction ---------------- */

  function startDriftChecks() {
    stopDriftChecks();
    driftTimer = setInterval(function () {
      if (!roomCode || !video || videoMismatch) return;
      if (isAdShowing()) { renderOverlay(); return; }
      if (buffering) return; // extrapolation paused while buffering
      chrome.runtime.sendMessage({ type: 'get-state', code: roomCode }, function (response) {
        if (!video || !roomCode) return;
        if (response && response.expired) {
          // Room aged out: reseed at this tab's current position.
          statusNote = 'Room expired — restarted at your current position.';
          joinRoom(roomCode, video.currentTime || 0, !video.paused && !video.ended);
          return;
        }
        if (!response || !response.state) return;
        var state = response.state;
        if (!Party.videoUrlsMatch(state.videoUrl, location.href)) {
          videoMismatch = true;
          renderOverlay();
          return;
        }
        lastKnownState = state;
        if (pendingLocalReport && state.updatedAt < pendingLocalReport.at) {
          // The room has not reflected our latest local action
          // yet: never revert it against the pre-action state.
          if (Date.now() - pendingLocalReport.at > 10000) {
            pendingLocalReport = null;
            reportLocalState('sync'); // the earlier report was lost; send it again
          } else {
            updateDriftSample();
          }
          return;
        }
        pendingLocalReport = null;
        if (Party.shouldPauseExtrapolation(
              { waiting: buffering, playbackRate: video.playbackRate },
              state.playbackRate)) {
          updateDriftSample();
          return;
        }
        var verdict = Party.classifyDriftCorrection(
          state, localSnapshot(), driftSample, Date.now());
        if (verdict === 'report') {
          // Divergence looks like user intent (playing flip or
          // seek-like jump): broadcast it instead of reverting.
          reportLocalState('sync');
        } else if (verdict === 'apply') {
          var drift = Party.computeDrift(
            video.currentTime || 0, state.position, state.updatedAt,
            Date.now(), state.playing, state.playbackRate);
          applyState(state, { forceSeek: Party.shouldResync(drift), resetGuard: true });
        } else {
          updateDriftSample();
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
    videoMismatch = false;
    chrome.runtime.sendMessage({
      type: 'join-party',
      code: roomCode,
      videoUrl: location.href,
      position: typeof seedPosition === 'number' ? seedPosition : (video ? video.currentTime || 0 : 0),
      playing: typeof seedPlaying === 'boolean' ? seedPlaying : (video ? !video.paused : false),
      playbackRate: video ? video.playbackRate || 1 : 1
    }, function (response) {
      if (response && response.videoMismatch) {
        videoMismatch = true;
        lastKnownState = response.state || null;
        renderOverlay();
        return;
      }
      if (response && response.state) {
        if (response.expired) {
          statusNote = 'That room had expired — restarted at your current position.';
        }
        // Seek to where the room is now — the shared link's t=
        // plus however long the room has been playing since.
        applyState(response.state, { forceSeek: true, resetGuard: true });
      }
      renderOverlay();
      startDriftChecks();
    });
  }

  function leaveRoom() {
    var code = roomCode;
    roomCode = null;
    lastKnownState = null;
    lastAppliedUpdatedAt = 0;
    videoMismatch = false;
    pendingState = null;
    statusNote = '';
    resetSyncTracking();
    stopDriftChecks();
    chrome.runtime.sendMessage({ type: 'leave-party', code: code }, function () {
      renderOverlay();
    });
    renderOverlay();
  }

  function createRoomHere() {
    if (!video) return;
    var position = video.currentTime || 0;
    chrome.runtime.sendMessage({
      type: 'create-party',
      code: Party.generateRoomCode(),
      videoUrl: location.href,
      position: position,
      playing: !video.paused && !video.ended,
      playbackRate: video.playbackRate || 1
    }, function (response) {
      if (response && response.state) {
        // The background may have regenerated the code on a
        // collision — always adopt the code it returned.
        roomCode = response.state.code;
        lastKnownState = response.state;
        lastAppliedUpdatedAt = response.state.updatedAt;
        lastAppliedSnapshot = null; // room seeded from this tab; nothing applied yet
        driftSample = null;
        pendingLocalReport = null;
        videoMismatch = false;
        statusNote = '';
        // Put the party params in the address bar so the URL is shareable.
        try {
          history.replaceState(null, '', Party.buildPartyLink(location.href, roomCode, position));
        } catch (e) { /* history may be restricted; overlay still shows the code */ }
        renderOverlay();
        startDriftChecks();
      }
    });
  }

  function bootRoomForPage() {
    var fromLink = Party.parsePartyLink(location.href);
    if (fromLink) {
      joinRoom(fromLink.code,
        fromLink.seconds === null ? undefined : fromLink.seconds,
        true);
      return;
    }
    // Maybe this tab already belongs to a room (e.g. after reload).
    chrome.runtime.sendMessage({ type: 'get-state' }, function (response) {
      if (response && response.state) {
        if (!Party.videoUrlsMatch(response.state.videoUrl, location.href)) {
          roomCode = response.state.code;
          lastKnownState = response.state;
          videoMismatch = true;
          renderOverlay();
          return;
        }
        roomCode = response.state.code;
        applyState(response.state, { forceSeek: true, resetGuard: true });
        startDriftChecks();
      }
      renderOverlay();
    });
  }

  /* ---------------- overlay (shadow DOM) ---------------- */

  function placeOverlay() {
    if (!overlayHost) return;
    var target = document.fullscreenElement || document.webkitFullscreenElement ||
                 document.documentElement;
    if (overlayHost.parentNode !== target) {
      target.appendChild(overlayHost);
    }
  }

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
      if (!roomCode || videoMismatch) return;
      chrome.runtime.sendMessage({ type: 'get-state', code: roomCode }, function (response) {
        if (response && response.state) {
          applyState(response.state, { forceSeek: true, resetGuard: true });
        }
      });
    });
    overlayEls.toggle.addEventListener('click', function () {
      if (!roomCode || !video || videoMismatch) return;
      // Decide the target state before toggling: video.play() is
      // async, so reading video.paused afterwards races. The
      // captured value is what the room is told, and renderOverlay
      // derives the button label from the same state.
      var willPlay = video.paused;
      suppressLocalEventsUntil = 0;
      clearTimeout(guardRecheckTimer);
      guardRecheckTimer = null;
      lastAppliedSnapshot = null;
      driftSample = null;
      pendingLocalReport = { at: Date.now() };
      if (willPlay) {
        var p = video.play();
        if (p && p.catch) p.catch(function () { /* autoplay blocked */ });
      } else {
        video.pause();
      }
      chrome.runtime.sendMessage({
        type: 'sync-state',
        code: roomCode,
        position: video.currentTime || 0,
        playing: willPlay,
        playbackRate: video.playbackRate || 1,
        videoUrl: location.href,
        action: willPlay ? 'play' : 'pause'
      }, function (response) {
        pendingLocalReport = null;
        if (response && response.state) {
          lastKnownState = response.state;
          lastAppliedUpdatedAt = response.state.updatedAt;
          lastAppliedSnapshot = {
            position: response.state.position,
            playing: !!response.state.playing,
            playbackRate: response.state.playbackRate || 1,
            appliedAt: Date.now(),
            autoplayBlocked: false
          };
        }
        renderOverlay();
      });
      renderOverlay();
    });
    overlayEls.leave.addEventListener('click', leaveRoom);
    overlayEls.start.addEventListener('click', createRoomHere);

    document.addEventListener('fullscreenchange', placeOverlay);
    document.addEventListener('webkitfullscreenchange', placeOverlay);
    placeOverlay();
  }

  function renderOverlay() {
    ensureOverlay();
    placeOverlay();
    overlayHost.style.display = uiState.visible ? 'block' : 'none';
    var inRoom = !!roomCode;
    overlayEls['room-actions'].style.display = inRoom ? 'flex' : 'none';
    overlayEls['start-actions'].style.display = inRoom ? 'none' : 'flex';
    overlayEls.code.style.display = inRoom ? 'block' : 'none';
    overlayEls.sync.disabled = videoMismatch;
    overlayEls.toggle.disabled = videoMismatch;
    if (inRoom) {
      overlayEls.code.textContent = roomCode;
      var state = lastKnownState;
      var position = video ? video.currentTime || 0 : (state ? state.position : 0);
      var playing = video ? !video.paused : (state ? state.playing : false);
      if (videoMismatch) {
        overlayEls.status.textContent =
          'This room is watching a different video — sync is off. ' +
          'Open the room\u2019s video to join, or Leave.';
      } else if (isAdShowing()) {
        overlayEls.status.textContent = 'Ad playing — sync paused until it ends.';
      } else if (statusNote) {
        overlayEls.status.textContent = statusNote;
      } else {
        overlayEls.status.textContent =
          (playing ? 'Playing' : 'Paused') + ' · ' + Party.formatTimestamp(position) +
          ' — share the link from the popup';
      }
      overlayEls.toggle.textContent = playing ? 'Pause for everyone' : 'Play for everyone';
    } else {
      overlayEls.status.textContent = video
        ? 'Sync this video across tabs in this browser.'
        : 'No video found on this page yet.';
    }
  }

  /* ---------------- messages ---------------- */

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message || typeof message.type !== 'string') return false;

    if (message.type === 'party-sync') {
      // Remote play/pause/seek from another tab in the room.
      // Stale broadcasts are dropped inside applyState.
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
      videoMismatch = false;
      if (message.state) {
        applyState(message.state, { forceSeek: true, resetGuard: true });
      }
      renderOverlay();
      startDriftChecks();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'party-left') {
      roomCode = null;
      lastKnownState = null;
      lastAppliedUpdatedAt = 0;
      videoMismatch = false;
      pendingState = null;
      statusNote = '';
      resetSyncTracking();
      stopDriftChecks();
      renderOverlay();
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  /* ---------------- boot ---------------- */

  startVideoWatch();
  bootRoomForPage();
  renderOverlay();
})();
