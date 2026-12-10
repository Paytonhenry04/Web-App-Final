const express = require('express');
const v = require('../validate');
const { requireAuth } = require('../middleware');
const { differential, handicapIndex } = require('../handicap');

module.exports = function roundRoutes(db) {
  const router = express.Router();
  router.use(requireAuth);

  const getCourse = db.prepare('SELECT * FROM courses WHERE id = ?');
  const getOwnRound = db.prepare('SELECT * FROM rounds WHERE id = ? AND user_id = ?');

  // Validates the round form. `existing` is passed on edit so a round whose course was
  // deleted can still be edited without picking a new course.
  function parseRound(body, existing = null) {
    const round = {
      played_on: v.date(body.playedOn, 'Date played', { required: true, noFuture: true }),
      score: v.int(body.score, 'Score', { min: 30, max: 200, required: true }),
      putts: v.int(body.putts, 'Putts', { min: 0, max: 100 }),
      fairways_hit: v.int(body.fairwaysHit, 'Fairways hit', { min: 0, max: 14 }),
      gir: v.int(body.gir, 'Greens in regulation', { min: 0, max: 18 }),
      notes: v.text(body.notes, 'Notes', { max: 500 })
    };
    if (round.putts !== null && round.putts > round.score) {
      throw new v.HttpError(400, "Putts can't be higher than your total score.");
    }

    const courseId = v.id(body.courseId);
    const keepSnapshot = existing && (courseId === existing.course_id || (!courseId && existing.course_id === null));
    if (keepSnapshot) {
      Object.assign(round, {
        course_id: existing.course_id,
        course_name: existing.course_name,
        course_par: existing.course_par,
        course_rating: existing.course_rating,
        course_slope: existing.course_slope
      });
    } else {
      const course = courseId && getCourse.get(courseId);
      if (!course) throw new v.HttpError(400, 'Pick a course from the list.');
      Object.assign(round, {
        course_id: course.id,
        course_name: course.name,
        course_par: course.par,
        course_rating: course.rating,
        course_slope: course.slope
      });
    }
    return round;
  }

  // Shared WHERE clause for the list, stats and filters.
  function buildFilter(req) {
    const where = ['user_id = ?'];
    const params = [req.session.userId];
    const courseId = v.id(req.query.course);
    if (req.query.course && req.query.course !== 'all') {
      if (!courseId) throw new v.HttpError(400, 'Invalid course filter.');
      where.push('course_id = ?');
      params.push(courseId);
    }
    const from = v.date(req.query.from, 'Start date');
    const to = v.date(req.query.to, 'End date');
    if (from && to && from > to) throw new v.HttpError(400, 'Start date must be on or before the end date.');
    if (from) { where.push('played_on >= ?'); params.push(from); }
    if (to) { where.push('played_on <= ?'); params.push(to); }
    return { where: where.join(' AND '), params };
  }

  const withDiff = (r) => ({ ...r, differential: differential(r.score, r.course_rating, r.course_slope) });

  // Round history with course/date filters and stats for the filtered set
  router.get('/', (req, res) => {
    const { where, params } = buildFilter(req);
    const rounds = db.prepare(`SELECT * FROM rounds WHERE ${where} ORDER BY played_on DESC, id DESC`).all(...params);
    const s = db.prepare(`
      SELECT COUNT(*) AS rounds,
             ROUND(AVG(score), 1) AS avgScore,
             MIN(score) AS bestScore,
             ROUND(AVG(putts), 1) AS avgPutts,
             ROUND(100.0 * SUM(fairways_hit) / (14 * COUNT(fairways_hit)), 0) AS fairwayPct,
             ROUND(100.0 * SUM(gir) / (18 * COUNT(gir)), 0) AS girPct
      FROM rounds WHERE ${where}`).get(...params);
    res.json({ rounds: rounds.map(withDiff), stats: s });
  });

  // Handicap index estimate (always uses the latest 20 rounds, ignores filters)
  router.get('/handicap', (req, res) => {
    const recent = db.prepare(`
      SELECT score, course_rating, course_slope FROM rounds
      WHERE user_id = ? ORDER BY played_on DESC, id DESC LIMIT 20`).all(req.session.userId);
    res.json(handicapIndex(recent));
  });

  // Export to CSV
  router.get('/export.csv', (req, res) => {
    const rows = db.prepare(`
      SELECT played_on, course_name, course_par, course_rating, course_slope, score, putts, fairways_hit, gir, notes
      FROM rounds WHERE user_id = ? ORDER BY played_on DESC, id DESC`).all(req.session.userId);

    // Quote every field, and neutralize spreadsheet formula injection (cells starting with = + - @).
    const cell = (val) => {
      if (val === null || val === undefined) return '';
      let s = String(val);
      if (typeof val === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const header = ['Date', 'Course', 'Par', 'Rating', 'Slope', 'Score', 'Differential', 'Putts', 'Fairways Hit', 'GIR', 'Notes'];
    const lines = rows.map((r) => [
      r.played_on, r.course_name, r.course_par, r.course_rating, r.course_slope, r.score,
      differential(r.score, r.course_rating, r.course_slope), r.putts, r.fairways_hit, r.gir, r.notes
    ].map(cell).join(','));

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="teesheet-rounds.csv"');
    res.send([header.join(','), ...lines].join('\r\n') + '\r\n');
  });

  // Log a round
  router.post('/', (req, res) => {
    const r = parseRound(req.body);
    const info = db.prepare(`
      INSERT INTO rounds (user_id, course_id, course_name, course_par, course_rating, course_slope,
                          played_on, score, putts, fairways_hit, gir, notes)
      VALUES (@user_id, @course_id, @course_name, @course_par, @course_rating, @course_slope,
              @played_on, @score, @putts, @fairways_hit, @gir, @notes)`).run({ ...r, user_id: req.session.userId });
    res.status(201).json(withDiff(getOwnRound.get(info.lastInsertRowid, req.session.userId)));
  });

  // Edit a round
  router.put('/:id', (req, res) => {
    const existing = getOwnRound.get(v.id(req.params.id), req.session.userId);
    if (!existing) throw new v.HttpError(404, 'Round not found.');
    const r = parseRound(req.body, existing);
    db.prepare(`
      UPDATE rounds SET course_id = @course_id, course_name = @course_name, course_par = @course_par,
             course_rating = @course_rating, course_slope = @course_slope, played_on = @played_on,
             score = @score, putts = @putts, fairways_hit = @fairways_hit, gir = @gir, notes = @notes
      WHERE id = @id AND user_id = @user_id`).run({ ...r, id: existing.id, user_id: req.session.userId });
    res.json(withDiff(getOwnRound.get(existing.id, req.session.userId)));
  });

  // Delete a round
  router.delete('/:id', (req, res) => {
    const info = db.prepare('DELETE FROM rounds WHERE id = ? AND user_id = ?').run(v.id(req.params.id), req.session.userId);
    if (info.changes === 0) throw new v.HttpError(404, 'Round not found.');
    res.json({ deleted: true });
  });

  return router;
};
