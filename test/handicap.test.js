const test = require('node:test');
const assert = require('node:assert/strict');
const { differential, handicapIndex } = require('../src/handicap');

const round = (score, rating = 72.0, slope = 113) => ({ score, course_rating: rating, course_slope: slope });

test('differential uses (113 / slope) x (score - rating), rounded to a tenth', () => {
  assert.equal(differential(85, 72.0, 113), 13.0);
  assert.equal(differential(90, 71.8, 128), 16.1); // 113/128 * 18.2 = 16.07
  assert.equal(differential(70, 72.0, 113), -2.0);
});

test('fewer than 3 rounds gives no index and says how many are needed', () => {
  assert.deepEqual(handicapIndex([]), { index: null, counted: 0, used: 0, needed: 3 });
  assert.deepEqual(handicapIndex([round(80), round(82)]), { index: null, counted: 2, used: 0, needed: 1 });
});

test('3 rounds uses the lowest differential minus 2.0', () => {
  assert.equal(handicapIndex([round(80), round(82), round(84)]).index, 6.0);
});

test('6 rounds averages the lowest 2 minus 1.0', () => {
  const r = handicapIndex([80, 82, 84, 86, 88, 90].map((s) => round(s)));
  assert.equal(r.index, 8.0); // (8 + 10) / 2 - 1
  assert.equal(r.used, 2);
});

test('only the 20 most recent rounds count, best 8 averaged', () => {
  const rounds = [...Array(20).fill(round(90)), round(72)]; // newest first, the old 72 is ignored
  const r = handicapIndex(rounds);
  assert.equal(r.counted, 20);
  assert.equal(r.used, 8);
  assert.equal(r.index, 18.0);
});

test('index is capped at 54.0 and can go negative (plus handicap)', () => {
  assert.equal(handicapIndex([round(200), round(200), round(200)]).index, 54.0);
  assert.equal(handicapIndex([round(68), round(68), round(68), round(68), round(68)]).index, -4.0);
});
