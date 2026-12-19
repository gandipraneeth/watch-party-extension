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
   * Elapsed wall time only counts while playing.
   */
  function expectedPosition(remoteTime, remoteUpdatedAt, now, playing) {
    var base = Number(remoteTime);
    if (!isFinite(base) || base < 0) base = 0;
    if (!playing) return base;
    var elapsed = (Number(now) - Number(remoteUpdatedAt)) / 1000;
    if (!isFinite(elapsed) || elapsed < 0) elapsed = 0;
    return base + elapsed;
  }

  /**
   * Drift in seconds: local position minus where the room should be.
   * Positive = local is ahead; negative = local is behind.
   * `playing` defaults to true; pass false for a paused room so the
   * elapsed wall time is not added.
   */
  function computeDrift(localTime, remoteTime, remoteUpdatedAt, now, playing) {
    var isPlaying = playing === undefined ? true : !!playing;
    var expected = expectedPosition(remoteTime, remoteUpdatedAt, now, isPlaying);
    var local = Number(localTime);
    if (!isFinite(local)) local = 0;
    return local - expected;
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

  return {
    ALPHABET: ALPHABET,
    CODE_LENGTH: CODE_LENGTH,
    DEFAULT_DRIFT_THRESHOLD: DEFAULT_DRIFT_THRESHOLD,
    generateRoomCode: generateRoomCode,
    isValidRoomCode: isValidRoomCode,
    normalizeRoomCode: normalizeRoomCode,
    parseTimestamp: parseTimestamp,
    formatTimestamp: formatTimestamp,
    parsePartyLink: parsePartyLink,
    buildPartyLink: buildPartyLink,
    expectedPosition: expectedPosition,
    computeDrift: computeDrift,
    shouldResync: shouldResync,
    clampSeek: clampSeek
  };
});
