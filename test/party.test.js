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
