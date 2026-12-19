/**
 * Watch Party — pure, testable party logic.
 *
 * UMD: works as a browser global (`window.Party`), in a content
 * script, and under Node (`require('../lib/party.js')`) for tests.
 * No DOM, no chrome.* APIs, no network — just data in, data out.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Party = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Unambiguous alphabet: no 0/O, no 1/I — codes survive being read
  // aloud or typed from a screenshot.
  var ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  var CODE_LENGTH = 6;
  var DEFAULT_DRIFT_THRESHOLD = 2; // seconds
  var ROOM_TTL_MS = 6 * 60 * 60 * 1000; // rooms expire after ~6 hours
  var ECHO_POSITION_EPSILON = 0.75; // seconds: local position this close to the applied target is an echo
  var ECHO_RATE_EPSILON = 0.01; // playbackRate this close to the applied rate is an echo
  var SEEK_JUMP_THRESHOLD = 2; // seconds beyond expected playback advance that counts as a seek-like jump

  /**
   * Generate a 6-character room code.
   * @param {function} [randomFn] returns [0,1) like Math.random.
   *        Injectable so tests can be deterministic.
   */
  function generateRoomCode(randomFn) {
    var rand = typeof randomFn === 'function' ? randomFn : Math.random;
    var code = '';
    for (var i = 0; i < CODE_LENGTH; i++) {
      var idx = Math.floor(rand() * ALPHABET.length);
      if (idx < 0) idx = 0;
      if (idx >= ALPHABET.length) idx = ALPHABET.length - 1;
      code += ALPHABET[idx];
    }
    return code;
  }

  /** True when `code` is a plausible room code (case-insensitive). */
  function isValidRoomCode(code) {
    if (typeof code !== 'string') return false;
    var normalized = code.trim().toUpperCase();
    if (normalized.length !== CODE_LENGTH) return false;
    for (var i = 0; i < normalized.length; i++) {
      if (ALPHABET.indexOf(normalized[i]) === -1) return false;
    }
    return true;
  }

  function normalizeRoomCode(code) {
    return typeof code === 'string' ? code.trim().toUpperCase() : '';
  }

  /**
   * Pick a room code that is not already taken. `isTaken(code)`
   * returns true when a live room already uses the code. Tries the
   * requested code first (when valid), then regenerates up to
   * `maxAttempts` times so a collision never overwrites a room.
   * Returns null when no free code was found.
   */
  function findAvailableCode(requestedCode, isTaken, randomFn, maxAttempts) {
    var taken = typeof isTaken === 'function' ? isTaken : function () { return false; };
    var attempts = typeof maxAttempts === 'number' && maxAttempts > 0 ? maxAttempts : 20;
    if (isValidRoomCode(requestedCode)) {
      var wanted = normalizeRoomCode(requestedCode);
      if (!taken(wanted)) return wanted;
    }
    for (var i = 0; i < attempts; i++) {
      var candidate = generateRoomCode(randomFn);
      if (!taken(candidate)) return candidate;
    }
    return null;
  }

  /**
   * Parse a timestamp string into seconds.
   * Accepts: "90", "90.5", "90s", "1m30s", "1h2m3s", "12:34", "1:02:03".
   * Returns null for anything unparseable.
   */
  function parseTimestamp(str) {
    if (typeof str === 'number') {
      return isFinite(str) && str >= 0 ? str : null;
    }
    if (typeof str !== 'string') return null;
    var s = str.trim().toLowerCase();
    if (!s) return null;

    // Colon form: MM:SS or H:MM:SS
    if (s.indexOf(':') !== -1) {
      var parts = s.split(':');
      if (parts.length < 2 || parts.length > 3) return null;
      var total = 0;
      for (var i = 0; i < parts.length; i++) {
        if (!/^\d+(\.\d+)?$/.test(parts[i])) return null;
        total = total * 60 + parseFloat(parts[i]);
      }
      return total;
    }

    // Unit form: 1h2m3s / 1m30s / 90s (also bare numbers)
    if (/^[0-9hms.\s]+$/.test(s) && /[hms]/.test(s)) {
      var compact = s.replace(/\s+/g, '');
      var match = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(compact);
      if (!match || (!match[1] && !match[2] && !match[3])) return null;
      return (parseFloat(match[1] || 0) * 3600) +
             (parseFloat(match[2] || 0) * 60) +
             parseFloat(match[3] || 0);
    }

    // Bare number of seconds
    if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
    return null;
  }

  /** Format seconds as "12:34", or "1:02:03" past an hour. */
  function formatTimestamp(seconds) {
    var n = Number(seconds);
    if (!isFinite(n) || n < 0) n = 0;
    n = Math.floor(n);
    var h = Math.floor(n / 3600);
    var m = Math.floor((n % 3600) / 60);
    var s = n % 60;
    var ss = s < 10 ? '0' + s : String(s);
    if (h > 0) {
      var mm = m < 10 ? '0' + m : String(m);
      return h + ':' + mm + ':' + ss;
    }
    return m + ':' + ss;
  }

  /**
   * Extract party info from a URL string.
   * Returns { code, seconds } or null when no valid party code is present.
   * `seconds` is null when the link carries no usable t= parameter.
   */
  function parsePartyLink(url) {
    if (typeof url !== 'string' || !url) return null;
    var parsed;
    try {
      parsed = new URL(url);
    } catch (e) {
      // Maybe a bare code was pasted — treat it as a code, not a link.
      if (isValidRoomCode(url)) {
        return { code: normalizeRoomCode(url), seconds: null };
      }
      return null;
    }
    var code = parsed.searchParams.get('party');
    if (!code || !isValidRoomCode(code)) return null;
    var t = parsed.searchParams.get('t');
    var seconds = t === null ? null : parseTimestamp(t);
    return { code: normalizeRoomCode(code), seconds: seconds };
  }

  /**
   * Build a shareable party link from a base video URL.
   * Sets party=<code> and (when seconds is a finite number) t=<seconds>,
   * preserving all other query parameters.
   */
  function buildPartyLink(baseUrl, code, seconds) {
    var parsed = new URL(baseUrl);
    parsed.searchParams.set('party', normalizeRoomCode(code));
    if (typeof seconds === 'number' && isFinite(seconds) && seconds >= 0) {
      parsed.searchParams.set('t', String(Math.floor(seconds)));
    } else {
      parsed.searchParams.delete('t');
    }
    return parsed.toString();
  }

  /**
   * Where should the remote video be *now*, given it was at
   * `remoteTime` seconds at wall-clock `remoteUpdatedAt` (ms epoch)?
   * Elapsed wall time only counts while playing, scaled by the
   * room's playback rate (defaults to 1).
   */
  function expectedPosition(remoteTime, remoteUpdatedAt, now, playing, rate) {
    var base = Number(remoteTime);
    if (!isFinite(base) || base < 0) base = 0;
    if (!playing) return base;
    var r = Number(rate);
    if (!isFinite(r) || r <= 0) r = 1;
    var elapsed = (Number(now) - Number(remoteUpdatedAt)) / 1000;
    if (!isFinite(elapsed) || elapsed < 0) elapsed = 0;
    return base + elapsed * r;
  }

  /**
   * Drift in seconds: local position minus where the room should be.
   * Positive = local is ahead; negative = local is behind.
   * `playing` defaults to true; pass false for a paused room so the
   * elapsed wall time is not added.
   */
  function computeDrift(localTime, remoteTime, remoteUpdatedAt, now, playing, rate) {
    var isPlaying = playing === undefined ? true : !!playing;
    var expected = expectedPosition(remoteTime, remoteUpdatedAt, now, isPlaying, rate);
    var local = Number(localTime);
    if (!isFinite(local)) local = 0;
    return local - expected;
  }

  /**
   * True when a room state is older than the TTL and must be treated
   * as expired. Age is measured from `createdAt` when present,
   * falling back to `updatedAt` for rooms stored before createdAt
   * existed. A missing/invalid timestamp counts as expired.
   */
  function isRoomExpired(state, now, ttlMs) {
    if (!state) return true;
    var ttl = typeof ttlMs === 'number' && ttlMs > 0 ? ttlMs : ROOM_TTL_MS;
    var born = Number(state.createdAt);
    if (!isFinite(born) || born <= 0) born = Number(state.updatedAt);
    if (!isFinite(born) || born <= 0) return true;
    var at = Number(now);
    if (!isFinite(at)) at = Date.now();
    return at - born > ttl;
  }

  /**
   * A stable identity for "which video is this URL". YouTube watch
   * URLs reduce to their `v` id (so youtu.be and youtube.com/watch
   * forms match); other URLs reduce to origin + path + sorted query
   * minus party/t params. Returns '' for unusable input.
   */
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

  /**
   * True when two URLs point at the same video. When either side
   * has no usable identity the answer is true — sync is only
   * refused on a positive mismatch, never on missing data.
   */
  function videoUrlsMatch(a, b) {
    var ka = videoKeyFromUrl(a);
    var kb = videoKeyFromUrl(b);
    if (!ka || !kb) return true;
    return ka === kb;
  }

  /**
   * True when an incoming broadcast is not newer than the last one
   * applied (updatedAt <= lastAppliedUpdatedAt) and must be ignored
   * so a delayed or duplicated message can never rewind playback.
   */
  function isStaleBroadcast(incomingUpdatedAt, lastAppliedUpdatedAt) {
    var incoming = Number(incomingUpdatedAt);
    var applied = Number(lastAppliedUpdatedAt);
    if (!isFinite(incoming)) return true;
    if (!isFinite(applied) || applied <= 0) return false;
    return incoming <= applied;
  }

  /**
   * True when extrapolation must pause: the local video is buffering
   * (`waiting`) or playing at a rate other than 1 while the room
   * state was recorded at rate 1 (or vice versa). Drift correction
   * against a 1x-extrapolated target would fight legitimate
   * playback in both cases.
   */
  function shouldPauseExtrapolation(local, remoteRate) {
    if (!local) return false;
    if (local.waiting) return true;
    var localRate = Number(local.playbackRate);
    if (!isFinite(localRate) || localRate <= 0) localRate = 1;
    var roomRate = Number(remoteRate);
    if (!isFinite(roomRate) || roomRate <= 0) roomRate = 1;
    return localRate !== roomRate;
  }

  /** True when a player class string signals an ad is showing. */
  function hasAdClass(className) {
    if (typeof className !== 'string') return false;
    return /(^|\s)(ad-showing|ad-interrupting)(\s|$)/.test(className);
  }

  /** True when drift is large enough to justify a resync seek. */
  function shouldResync(drift, threshold) {
    var limit = typeof threshold === 'number' && isFinite(threshold) && threshold >= 0
      ? threshold
      : DEFAULT_DRIFT_THRESHOLD;
    return Math.abs(Number(drift) || 0) > limit;
  }

  /** Clamp a seek target into [0, duration] (duration may be unknown). */
  function clampSeek(time, duration) {
    var t = Number(time);
    if (!isFinite(t) || t < 0) t = 0;
    var d = Number(duration);
    if (isFinite(d) && d > 0 && t > d) t = d;
    return t;
  }

  /** Normalise a playback rate: anything unusable becomes 1. */
  function normalizeRate(rate) {
    var r = Number(rate);
    return isFinite(r) && r > 0 ? r : 1;
  }

  /**
   * True when a local video state merely echoes the last applied
   * remote state. `applied` is the snapshot applyState enforced
   * locally ({ position, playing, playbackRate, appliedAt }):
   * position is where the video was left (the seek target, or the
   * untouched position when no seek was needed). `local` is the
   * state observed when a play/pause/seeked/ratechange event
   * fired ({ position, playing, playbackRate, seeking }).
   *
   * An event is an echo only when everything matches: same
   * playing flag, same rate, and a position within
   * ECHO_POSITION_EPSILON of where the applied state should be
   * by now. Any divergence means the user did something new.
   * While a seek is still in flight the position has not settled,
   * so it is not judged yet — the seeked event is judged when it
   * lands.
   */
  function isEchoOfApplied(applied, local, now) {
    if (!applied || !local) return false;
    if (!!local.playing !== !!applied.playing) return false;
    if (Math.abs(normalizeRate(local.playbackRate) - normalizeRate(applied.playbackRate)) > ECHO_RATE_EPSILON) {
      return false;
    }
    if (local.seeking) return true;
    var pos = Number(local.position);
    if (!isFinite(pos)) return false;
    var expected = expectedPosition(
      applied.position, applied.appliedAt, now, applied.playing, applied.playbackRate);
    return Math.abs(pos - expected) <= ECHO_POSITION_EPSILON;
  }

  /**
   * Decide what to do with a local play/pause/seek/rate event:
   * 'suppress' when it only echoes the applied remote state
   * inside the echo-guard window, 'report' otherwise. Outside
   * the window (or with nothing applied) every event reports.
   */
  function decideLocalEvent(applied, local, now, guardUntil) {
    if (!applied) return 'report';
    if (Number(now) >= Number(guardUntil)) return 'report';
    return isEchoOfApplied(applied, local, now) ? 'suppress' : 'report';
  }

  /**
   * Post-guard safety net: true when the local state has diverged
   * from the applied snapshot in a way that indicates user intent
   * and must be reported rather than reverted — the playing flag
   * flipped, the rate changed, or the position is beyond the
   * drift threshold from where the applied state should be
   * (playback cannot drift that far inside the guard window, so
   * it must have been a seek). Slow divergence within the
   * threshold is ordinary drift and returns false. A play()
   * attempt the browser blocked (snapshot.autoplayBlocked) is
   * not user intent.
   */
  function isUserIntentDivergence(applied, local, now, driftThreshold) {
    if (!applied || !local) return false;
    if (!!local.playing !== !!applied.playing) {
      if (applied.playing && applied.autoplayBlocked) return false;
      return true;
    }
    if (Math.abs(normalizeRate(local.playbackRate) - normalizeRate(applied.playbackRate)) > ECHO_RATE_EPSILON) {
      return true;
    }
    var pos = Number(local.position);
    if (!isFinite(pos)) return false;
    var expected = expectedPosition(
      applied.position, applied.appliedAt, now, applied.playing, applied.playbackRate);
    return shouldResync(pos - expected, driftThreshold);
  }

  /**
   * Classify a drift-check divergence between the room state and
   * the local video: 'none' (in sync), 'apply' (correct the
   * local video toward the room), or 'report' (the divergence is
   * user intent — broadcast the local state instead of
   * reverting it).
   *
   * `sample` is the local state at the previous drift tick
   * ({ position, playing, playbackRate, at }), or null when an
   * apply, report, or buffering stall intervened (so no local
   * trajectory can be inferred). User intent is recognised when
   * the playing flag changed since the sample with no apply
   * intervening, or the position jumped by more than
   * SEEK_JUMP_THRESHOLD beyond the advance playback alone
   * explains. Slow divergence along the sample trajectory is
   * genuine drift and is corrected.
   */
  function classifyDriftCorrection(room, local, sample, now) {
    if (!room || !local) return 'none';
    var drift = computeDrift(
      local.position, room.position, room.updatedAt, now, room.playing, room.playbackRate);
    var playingMismatch = !!local.playing !== !!room.playing;
    var drifted = shouldResync(drift);
    if (!playingMismatch && !drifted) return 'none';
    if (sample) {
      if (playingMismatch && !!local.playing !== !!sample.playing) return 'report';
      if (drifted) {
        var advance = sample.playing
          ? Math.max(0, (Number(now) - Number(sample.at)) / 1000) * normalizeRate(sample.playbackRate)
          : 0;
        var jump = Math.abs(Number(local.position) - (Number(sample.position) + advance));
        if (jump > SEEK_JUMP_THRESHOLD) return 'report';
      }
    }
    return 'apply';
  }

  return {
    ALPHABET: ALPHABET,
    CODE_LENGTH: CODE_LENGTH,
    DEFAULT_DRIFT_THRESHOLD: DEFAULT_DRIFT_THRESHOLD,
    ROOM_TTL_MS: ROOM_TTL_MS,
    ECHO_POSITION_EPSILON: ECHO_POSITION_EPSILON,
    ECHO_RATE_EPSILON: ECHO_RATE_EPSILON,
    SEEK_JUMP_THRESHOLD: SEEK_JUMP_THRESHOLD,
    generateRoomCode: generateRoomCode,
    isValidRoomCode: isValidRoomCode,
    normalizeRoomCode: normalizeRoomCode,
    findAvailableCode: findAvailableCode,
    parseTimestamp: parseTimestamp,
    formatTimestamp: formatTimestamp,
    parsePartyLink: parsePartyLink,
    buildPartyLink: buildPartyLink,
    expectedPosition: expectedPosition,
    computeDrift: computeDrift,
    shouldResync: shouldResync,
    clampSeek: clampSeek,
    isRoomExpired: isRoomExpired,
    videoKeyFromUrl: videoKeyFromUrl,
    videoUrlsMatch: videoUrlsMatch,
    isStaleBroadcast: isStaleBroadcast,
    shouldPauseExtrapolation: shouldPauseExtrapolation,
    hasAdClass: hasAdClass,
    normalizeRate: normalizeRate,
    isEchoOfApplied: isEchoOfApplied,
    decideLocalEvent: decideLocalEvent,
    isUserIntentDivergence: isUserIntentDivergence,
    classifyDriftCorrection: classifyDriftCorrection
  };
});
