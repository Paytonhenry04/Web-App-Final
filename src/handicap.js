// Handicap estimate based on the World Handicap System (WHS) lookup table.
// It uses gross scores (no net double bogey adjustment), so it is labeled an estimate in the UI.

// Number of rounds on file -> [differentials to average, adjustment]
const WHS_TABLE = {
  3: [1, -2.0], 4: [1, -1.0], 5: [1, 0], 6: [2, -1.0], 7: [2, 0], 8: [2, 0],
  9: [3, 0], 10: [3, 0], 11: [3, 0], 12: [4, 0], 13: [4, 0], 14: [4, 0],
  15: [5, 0], 16: [5, 0], 17: [6, 0], 18: [6, 0], 19: [7, 0], 20: [8, 0]
};
const MAX_INDEX = 54.0;
const round1 = (n) => Math.round(n * 10) / 10;

// Score differential = (113 / slope) x (score - course rating)
function differential(score, rating, slope) {
  return round1((113 / slope) * (score - rating));
}

// rounds: newest first, each with { score, course_rating, course_slope }
function handicapIndex(rounds) {
  const recent = rounds.slice(0, 20);
  const counted = recent.length;
  if (counted < 3) {
    return { index: null, counted, used: 0, needed: 3 - counted };
  }
  const [used, adjustment] = WHS_TABLE[counted];
  const best = recent
    .map((r) => differential(r.score, r.course_rating, r.course_slope))
    .sort((a, b) => a - b)
    .slice(0, used);
  const avg = best.reduce((sum, d) => sum + d, 0) / used;
  return { index: Math.min(round1(avg + adjustment), MAX_INDEX), counted, used, needed: 0 };
}

module.exports = { differential, handicapIndex };
