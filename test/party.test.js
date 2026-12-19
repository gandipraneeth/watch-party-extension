'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Party = require('../lib/party.js');

test('generateRoomCode returns a 6-char code from the unambiguous alphabet', () => {
  for (let i = 0; i < 200; i++) {
    const code = Party.generateRoomCode();
    assert.equal(code.length, 6);
    assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    assert.ok(!/[0O1I]/.test(code), `code ${code} contains an ambiguous character`);
  }
});

test('generateRoomCode is deterministic with an injected randomFn', () => {
  assert.equal(Party.generateRoomCode(() => 0), 'AAAAAA');
  assert.equal(Party.generateRoomCode(() => 0.999999), '999999');
  const seq = [0, 0.5, 0.25, 0.75, 0.1, 0.9];
  let i = 0;
  const code = Party.generateRoomCode(() => seq[i++]);
  assert.equal(code.length, 6);
  assert.equal(code[0], Party.ALPHABET[0]);
});

test('isValidRoomCode accepts generated codes and rejects junk', () => {
  assert.equal(Party.isValidRoomCode('ABC234'), true);
  assert.equal(Party.isValidRoomCode('abc234'), true); // case-insensitive
  assert.equal(Party.isValidRoomCode('ABC23'), false); // too short
  assert.equal(Party.isValidRoomCode('ABC2345'), false); // too long
  assert.equal(Party.isValidRoomCode('ABO234'), false); // ambiguous O
  assert.equal(Party.isValidRoomCode('AB1234'), false); // ambiguous 1
  assert.equal(Party.isValidRoomCode(''), false);
  assert.equal(Party.isValidRoomCode(null), false);
  assert.equal(Party.isValidRoomCode(123456), false);
});

test('parseTimestamp handles bare, unit, and colon forms', () => {
  assert.equal(Party.parseTimestamp('90'), 90);
  assert.equal(Party.parseTimestamp('90.5'), 90.5);
  assert.equal(Party.parseTimestamp('90s'), 90);
  assert.equal(Party.parseTimestamp('1m30s'), 90);
  assert.equal(Party.parseTimestamp('1h2m3s'), 3723);
  assert.equal(Party.parseTimestamp('2m'), 120);
  assert.equal(Party.parseTimestamp('12:34'), 754);
  assert.equal(Party.parseTimestamp('1:02:03'), 3723);
  assert.equal(Party.parseTimestamp('0:00'), 0);
  assert.equal(Party.parseTimestamp(42), 42);
});

test('parseTimestamp returns null for garbage', () => {
  assert.equal(Party.parseTimestamp(''), null);
  assert.equal(Party.parseTimestamp('soon'), null);
  assert.equal(Party.parseTimestamp('-5'), null);
  assert.equal(Party.parseTimestamp('1:2:3:4'), null);
  assert.equal(Party.parseTimestamp(null), null);
  assert.equal(Party.parseTimestamp(undefined), null);
});

test('formatTimestamp formats minutes and hours', () => {
  assert.equal(Party.formatTimestamp(0), '0:00');
  assert.equal(Party.formatTimestamp(9), '0:09');
  assert.equal(Party.formatTimestamp(754), '12:34');
  assert.equal(Party.formatTimestamp(3723), '1:02:03');
  assert.equal(Party.formatTimestamp(754.9), '12:34'); // floors
  assert.equal(Party.formatTimestamp(-5), '0:00');
  assert.equal(Party.formatTimestamp(NaN), '0:00');
});

test('formatTimestamp and parseTimestamp round-trip', () => {
  for (const seconds of [0, 9, 59, 60, 754, 3599, 3600, 3723, 7325]) {
    assert.equal(Party.parseTimestamp(Party.formatTimestamp(seconds)), seconds);
  }
});

test('buildPartyLink adds party and t params, preserving others', () => {
  const link = Party.buildPartyLink('https://www.youtube.com/watch?v=abc123', 'K7PX2Q', 754);
  const url = new URL(link);
  assert.equal(url.searchParams.get('v'), 'abc123');
  assert.equal(url.searchParams.get('party'), 'K7PX2Q');
  assert.equal(url.searchParams.get('t'), '754');
});

test('buildPartyLink overwrites stale party/t params and floors seconds', () => {
  const link = Party.buildPartyLink(
    'https://www.youtube.com/watch?v=abc123&party=OLD999&t=10', 'k7px2q', 90.7);
  const url = new URL(link);
  assert.equal(url.searchParams.get('party'), 'K7PX2Q'); // normalised uppercase
  assert.equal(url.searchParams.get('t'), '90');
});

test('buildPartyLink omits t when seconds is not a finite number', () => {
  const link = Party.buildPartyLink('https://example.com/v?t=10', 'K7PX2Q', null);
  assert.equal(new URL(link).searchParams.get('t'), null);
});

test('parsePartyLink extracts code and timestamp', () => {
  assert.deepEqual(
    Party.parsePartyLink('https://www.youtube.com/watch?v=abc&party=K7PX2Q&t=754'),
    { code: 'K7PX2Q', seconds: 754 });
  assert.deepEqual(
    Party.parsePartyLink('https://www.youtube.com/watch?v=abc&party=k7px2q&t=1m30s'),
    { code: 'K7PX2Q', seconds: 90 });
  assert.deepEqual(
    Party.parsePartyLink('https://example.com/video?party=K7PX2Q'),
    { code: 'K7PX2Q', seconds: null });
});

test('parsePartyLink accepts a bare code and rejects non-party links', () => {
  assert.deepEqual(Party.parsePartyLink('K7PX2Q'), { code: 'K7PX2Q', seconds: null });
  assert.equal(Party.parsePartyLink('https://www.youtube.com/watch?v=abc'), null);
  assert.equal(Party.parsePartyLink('https://example.com/?party=NOPE'), null); // invalid code
  assert.equal(Party.parsePartyLink('not a url'), null);
  assert.equal(Party.parsePartyLink(''), null);
  assert.equal(Party.parsePartyLink(null), null);
});

test('buildPartyLink -> parsePartyLink round-trips', () => {
  const link = Party.buildPartyLink('https://www.youtube.com/watch?v=xyz', 'M4T8WD', 123);
  assert.deepEqual(Party.parsePartyLink(link), { code: 'M4T8WD', seconds: 123 });
});

test('expectedPosition advances only while playing', () => {
  const t0 = 1_700_000_000_000;
  assert.equal(Party.expectedPosition(100, t0, t0 + 10_000, true), 110);
  assert.equal(Party.expectedPosition(100, t0, t0 + 10_000, false), 100);
  assert.equal(Party.expectedPosition(100, t0, t0, true), 100);
  // Clock skew (now before updatedAt) never rewinds.
  assert.equal(Party.expectedPosition(100, t0, t0 - 5_000, true), 100);
});

test('computeDrift measures local minus expected remote position', () => {
  const t0 = 1_700_000_000_000;
  // Room was at 100s at t0, playing; 10s later it should be at 110s.
  assert.equal(Party.computeDrift(110, 100, t0, t0 + 10_000, true), 0);
  assert.equal(Party.computeDrift(115, 100, t0, t0 + 10_000, true), 5); // ahead
  assert.equal(Party.computeDrift(105, 100, t0, t0 + 10_000, true), -5); // behind
  // Paused room: elapsed wall time does not count.
  assert.equal(Party.computeDrift(100, 100, t0, t0 + 60_000, false), 0);
  // Default playing=true per the original 4-arg signature.
  assert.equal(Party.computeDrift(110, 100, t0, t0 + 10_000), 0);
});

test('shouldResync triggers only beyond the threshold', () => {
  assert.equal(Party.shouldResync(0), false);
  assert.equal(Party.shouldResync(2), false); // at threshold: not beyond
  assert.equal(Party.shouldResync(2.1), true);
  assert.equal(Party.shouldResync(-3), true);
  assert.equal(Party.shouldResync(0.5, 0.25), true); // custom threshold
  assert.equal(Party.shouldResync(1, 5), false);
});

test('clampSeek keeps seeks inside the video', () => {
  assert.equal(Party.clampSeek(50, 100), 50);
  assert.equal(Party.clampSeek(-5, 100), 0);
  assert.equal(Party.clampSeek(150, 100), 100);
  assert.equal(Party.clampSeek(150, NaN), 150); // unknown duration
  assert.equal(Party.clampSeek(150, Infinity), 150); // live stream
  assert.equal(Party.clampSeek(NaN, 100), 0);
});

test('expectedPosition scales elapsed time by playback rate', () => {
  const t0 = 1_700_000_000_000;
  assert.equal(Party.expectedPosition(100, t0, t0 + 10_000, true, 1.5), 115);
  assert.equal(Party.expectedPosition(100, t0, t0 + 10_000, true, 0.5), 105);
  assert.equal(Party.expectedPosition(100, t0, t0 + 10_000, true, 0), 110); // bad rate -> 1
  assert.equal(Party.computeDrift(115, 100, t0, t0 + 10_000, true, 1.5), 0);
});

test('isRoomExpired expires rooms older than the 6h TTL', () => {
  const t0 = 1_700_000_000_000;
  const hour = 60 * 60 * 1000;
  assert.equal(Party.ROOM_TTL_MS, 6 * hour);
  assert.equal(Party.isRoomExpired({ createdAt: t0, updatedAt: t0 }, t0 + hour), false);
  assert.equal(Party.isRoomExpired({ createdAt: t0, updatedAt: t0 + 7 * hour }, t0 + 7 * hour), true);
  // Exactly at the TTL boundary the room is still alive.
  assert.equal(Party.isRoomExpired({ createdAt: t0 }, t0 + Party.ROOM_TTL_MS), false);
  assert.equal(Party.isRoomExpired({ createdAt: t0 }, t0 + Party.ROOM_TTL_MS + 1), true);
  // Legacy rooms without createdAt fall back to updatedAt.
  assert.equal(Party.isRoomExpired({ updatedAt: t0 }, t0 + 7 * hour), true);
  assert.equal(Party.isRoomExpired({ updatedAt: t0 }, t0 + hour), false);
  // Missing state or timestamps count as expired.
  assert.equal(Party.isRoomExpired(null, t0), true);
  assert.equal(Party.isRoomExpired({}, t0), true);
  // Custom TTL is honoured.
  assert.equal(Party.isRoomExpired({ createdAt: t0 }, t0 + 2000, 1000), true);
});

test('videoUrlsMatch identifies the same video across URL forms', () => {
  assert.equal(Party.videoUrlsMatch(
    'https://www.youtube.com/watch?v=abc123&party=K7PX2Q&t=90',
    'https://www.youtube.com/watch?v=abc123'), true);
  assert.equal(Party.videoUrlsMatch(
    'https://youtu.be/abc123?t=90',
    'https://m.youtube.com/watch?v=abc123'), true);
  assert.equal(Party.videoUrlsMatch(
    'https://www.youtube.com/shorts/abc123',
    'https://www.youtube.com/watch?v=abc123'), true);
  assert.equal(Party.videoUrlsMatch(
    'https://www.youtube.com/watch?v=abc123',
    'https://www.youtube.com/watch?v=xyz789'), false);
  assert.equal(Party.videoUrlsMatch(
    'https://example.com/video?id=1&party=K7PX2Q',
    'https://example.com/video?id=1'), true);
  assert.equal(Party.videoUrlsMatch(
    'https://example.com/video?id=1',
    'https://example.com/video?id=2'), false);
  // Missing data never counts as a mismatch.
  assert.equal(Party.videoUrlsMatch('', 'https://www.youtube.com/watch?v=abc123'), true);
  assert.equal(Party.videoUrlsMatch('not a url', 'https://example.com/v'), true);
});

test('isStaleBroadcast drops broadcasts that are not newer than the last applied', () => {
  assert.equal(Party.isStaleBroadcast(2000, 1000), false); // newer: apply
  assert.equal(Party.isStaleBroadcast(1000, 1000), true); // duplicate: drop
  assert.equal(Party.isStaleBroadcast(500, 1000), true); // delayed: drop
  assert.equal(Party.isStaleBroadcast(1000, 0), false); // nothing applied yet
  assert.equal(Party.isStaleBroadcast(NaN, 1000), true); // unusable timestamp
});

test('findAvailableCode regenerates instead of overwriting a taken code', () => {
  const taken = new Set(['AAAAAA', 'BBBBBB']);
  const isTaken = (code) => taken.has(code);
  // Free requested code is kept (normalised).
  assert.equal(Party.findAvailableCode('k7px2q', isTaken, () => 0), 'K7PX2Q');
  // Taken requested code regenerates: randomFn () => 0 yields AAAAAA
  // (taken), so inject a sequence that lands on a free code.
  const seq = [0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
  let i = 0;
  const regenerated = Party.findAvailableCode('AAAAAA', isTaken, () => seq[i++]);
  assert.ok(regenerated && !taken.has(regenerated));
  assert.equal(Party.isValidRoomCode(regenerated), true);
  // Invalid requested codes are replaced, never returned as-is.
  assert.equal(Party.isValidRoomCode(Party.findAvailableCode('NOPE!', isTaken, () => 0.25)), true);
  // Gives up (null) when every candidate is taken.
  assert.equal(Party.findAvailableCode('AAAAAA', () => true, () => 0, 3), null);
});

test('shouldPauseExtrapolation pauses while buffering or off-rate', () => {
  assert.equal(Party.shouldPauseExtrapolation({ waiting: true, playbackRate: 1 }, 1), true);
  assert.equal(Party.shouldPauseExtrapolation({ waiting: false, playbackRate: 1.5 }, 1), true);
  assert.equal(Party.shouldPauseExtrapolation({ waiting: false, playbackRate: 1 }, 1.5), true);
  assert.equal(Party.shouldPauseExtrapolation({ waiting: false, playbackRate: 1.5 }, 1.5), false);
  assert.equal(Party.shouldPauseExtrapolation({ waiting: false, playbackRate: 1 }, 1), false);
  assert.equal(Party.shouldPauseExtrapolation(null, 1), false);
});

test('hasAdClass detects YouTube ad player classes', () => {
  assert.equal(Party.hasAdClass('html5-video-player ad-showing'), true);
  assert.equal(Party.hasAdClass('ad-interrupting'), true);
  assert.equal(Party.hasAdClass('html5-video-player'), false);
  assert.equal(Party.hasAdClass('not-ad-showing'), false);
  assert.equal(Party.hasAdClass(''), false);
  assert.equal(Party.hasAdClass(null), false);
});

test('decideLocalEvent suppresses echoes of the applied state', () => {
  const t0 = 1_700_000_000_000;
  const guardUntil = t0 + 1200;
  // Echo seek: remote seek to 40 (paused) lands at 40.1.
  const appliedSeek = { position: 40, playing: false, playbackRate: 1, appliedAt: t0 };
  assert.equal(Party.decideLocalEvent(appliedSeek,
    { position: 40.1, playing: false, playbackRate: 1 }, t0 + 100, guardUntil), 'suppress');
  // Echo pause: remote pause applied at the untouched position 12.67.
  const appliedPause = { position: 12.67, playing: false, playbackRate: 1, appliedAt: t0 };
  assert.equal(Party.decideLocalEvent(appliedPause,
    { position: 12.67, playing: false, playbackRate: 1 }, t0 + 5, guardUntil), 'suppress');
  // Echo play: remote play at 10; the play event lands 300ms later at 10.3.
  const appliedPlay = { position: 10, playing: true, playbackRate: 1, appliedAt: t0 };
  assert.equal(Party.decideLocalEvent(appliedPlay,
    { position: 10.3, playing: true, playbackRate: 1 }, t0 + 300, guardUntil), 'suppress');
  // Seek still in flight: position not settled, judged on seeked instead.
  assert.equal(Party.decideLocalEvent(appliedPlay,
    { position: 3, playing: true, playbackRate: 1, seeking: true }, t0 + 50, guardUntil), 'suppress');
  // Rate echo: applied 1.5x, ratechange lands at 1.5x (10 + 0.1s * 1.5 = 10.15).
  const appliedRate = { position: 10, playing: true, playbackRate: 1.5, appliedAt: t0 };
  assert.equal(Party.decideLocalEvent(appliedRate,
    { position: 10.15, playing: true, playbackRate: 1.5 }, t0 + 100, guardUntil), 'suppress');
});

test('decideLocalEvent reports genuine actions inside the guard window', () => {
  const t0 = 1_700_000_000_000;
  const guardUntil = t0 + 1200;
  const appliedPause = { position: 12.67, playing: false, playbackRate: 1, appliedAt: t0 };
  // Genuine seek elsewhere 5ms after a remote pause.
  assert.equal(Party.decideLocalEvent(appliedPause,
    { position: 35, playing: false, playbackRate: 1 }, t0 + 5, guardUntil), 'report');
  // Genuine play 1ms after a remote pause.
  assert.equal(Party.decideLocalEvent(appliedPause,
    { position: 12.67, playing: true, playbackRate: 1 }, t0 + 1, guardUntil), 'report');
  // Genuine pause after an applied play.
  const appliedPlay = { position: 10, playing: true, playbackRate: 1, appliedAt: t0 };
  assert.equal(Party.decideLocalEvent(appliedPlay,
    { position: 10.2, playing: false, playbackRate: 1 }, t0 + 200, guardUntil), 'report');
  // Genuine rate change after an applied rate.
  const appliedRate = { position: 10, playing: true, playbackRate: 1.5, appliedAt: t0 };
  assert.equal(Party.decideLocalEvent(appliedRate,
    { position: 10.15, playing: true, playbackRate: 2 }, t0 + 100, guardUntil), 'report');
  // Position epsilon boundary: +0.43s is an echo, +0.83s is genuine.
  assert.equal(Party.decideLocalEvent(appliedPause,
    { position: 13.1, playing: false, playbackRate: 1 }, t0 + 100, guardUntil), 'suppress');
  assert.equal(Party.decideLocalEvent(appliedPause,
    { position: 13.5, playing: false, playbackRate: 1 }, t0 + 100, guardUntil), 'report');
});

test('decideLocalEvent always reports outside the guard window', () => {
  const t0 = 1_700_000_000_000;
  const applied = { position: 10, playing: true, playbackRate: 1, appliedAt: t0 };
  assert.equal(Party.decideLocalEvent(applied,
    { position: 11.2, playing: true, playbackRate: 1 }, t0 + 1200, t0 + 1200), 'report');
  assert.equal(Party.decideLocalEvent(null,
    { position: 0, playing: false, playbackRate: 1 }, t0, t0 + 1200), 'report');
});

test('isUserIntentDivergence flags post-guard divergence that must be reported', () => {
  const t0 = 1_700_000_000_000;
  const appliedPause = { position: 12.67, playing: false, playbackRate: 1, appliedAt: t0 };
  // Playing flip after an applied pause.
  assert.equal(Party.isUserIntentDivergence(appliedPause,
    { position: 12.67, playing: true, playbackRate: 1 }, t0 + 1250), true);
  // Seek-like position jump after an applied pause.
  assert.equal(Party.isUserIntentDivergence(appliedPause,
    { position: 35, playing: false, playbackRate: 1 }, t0 + 1250), true);
  // Still matching the applied state: nothing to report.
  assert.equal(Party.isUserIntentDivergence(appliedPause,
    { position: 12.67, playing: false, playbackRate: 1 }, t0 + 1250), false);
  // Slow drift while playing (expected 11.25, off by 1.25): not user intent.
  const appliedPlay = { position: 10, playing: true, playbackRate: 1, appliedAt: t0 };
  assert.equal(Party.isUserIntentDivergence(appliedPlay,
    { position: 12.5, playing: true, playbackRate: 1 }, t0 + 1250), false);
  // Seek-like jump while playing (expected 11.25, at 15): user intent.
  assert.equal(Party.isUserIntentDivergence(appliedPlay,
    { position: 15, playing: true, playbackRate: 1 }, t0 + 1250), true);
  // Autoplay-blocked play attempt is not user intent.
  const blocked = { position: 10, playing: true, playbackRate: 1, appliedAt: t0, autoplayBlocked: true };
  assert.equal(Party.isUserIntentDivergence(blocked,
    { position: 10, playing: false, playbackRate: 1 }, t0 + 1250), false);
  // Rate divergence is user intent.
  assert.equal(Party.isUserIntentDivergence(appliedPlay,
    { position: 11.25, playing: true, playbackRate: 1.5 }, t0 + 1250), true);
});

test('classifyDriftCorrection corrects slow drift but reports user jumps', () => {
  const t0 = 1_700_000_000_000;
  const roomPaused = { position: 40, playing: false, playbackRate: 1, updatedAt: t0 };
  // In sync: nothing to do.
  assert.equal(Party.classifyDriftCorrection(roomPaused,
    { position: 40.5, playing: false, playbackRate: 1 },
    { position: 40.5, playing: false, playbackRate: 1, at: t0 }, t0 + 5000), 'none');
  const roomPlaying = { position: 100, playing: true, playbackRate: 1, updatedAt: t0 };
  // Slow drift: local was already +3 ahead at the last tick and
  // advanced smoothly (103 -> 108 over 5s): correct it.
  assert.equal(Party.classifyDriftCorrection(roomPlaying,
    { position: 108, playing: true, playbackRate: 1 },
    { position: 103, playing: true, playbackRate: 1, at: t0 }, t0 + 5000), 'apply');
  // Seek-like jump: playback explains 105, local is at 112: report.
  assert.equal(Party.classifyDriftCorrection(roomPlaying,
    { position: 112, playing: true, playbackRate: 1 },
    { position: 100, playing: true, playbackRate: 1, at: t0 }, t0 + 5000), 'report');
  // User paused since the last tick with no apply intervening: report.
  assert.equal(Party.classifyDriftCorrection(roomPlaying,
    { position: 105, playing: false, playbackRate: 1 },
    { position: 100, playing: true, playbackRate: 1, at: t0 }, t0 + 5000), 'report');
  // No sample (an apply intervened, e.g. autoplay retry): apply.
  assert.equal(Party.classifyDriftCorrection(roomPlaying,
    { position: 100, playing: false, playbackRate: 1 }, null, t0 + 5000), 'apply');
  // Paused room, local seeked +5 since the sample: report.
  assert.equal(Party.classifyDriftCorrection(roomPaused,
    { position: 45, playing: false, playbackRate: 1 },
    { position: 40, playing: false, playbackRate: 1, at: t0 }, t0 + 5000), 'report');
  // Paused room, local already at 45 at the sample (the room
  // moved, the local video did not jump): apply.
  assert.equal(Party.classifyDriftCorrection(roomPaused,
    { position: 45, playing: false, playbackRate: 1 },
    { position: 45, playing: false, playbackRate: 1, at: t0 }, t0 + 5000), 'apply');
});
