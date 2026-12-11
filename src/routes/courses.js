const express = require('express');
const v = require('../validate');
const { requireAuth, requireAdmin } = require('../middleware');

module.exports = function courseRoutes(db) {
  const router = express.Router();
  const adminOnly = requireAdmin(db);
  router.use(requireAuth);

  function parseCourse(body) {
    return {
      name: v.text(body.name, 'Course name', { min: 2, max: 80, required: true }),
      city: v.text(body.city, 'City', { max: 60 }),
      par: v.int(body.par, 'Par', { min: 27, max: 80, required: true }),
      rating: v.decimal(body.rating, 'Course rating', { min: 20, max: 90 }),
      slope: v.int(body.slope, 'Slope', { min: 55, max: 155, required: true })
    };
  }

  const nameTaken = (name, exceptId = 0) =>
    db.prepare('SELECT 1 FROM courses WHERE name = ? AND id != ?').get(name, exceptId);

  // Everyone logged in can read the course list (for the round form). Admins also see usage counts.
  router.get('/', (req, res) => {
    const courses = db.prepare(`
      SELECT c.*, (SELECT COUNT(*) FROM rounds r WHERE r.course_id = c.id) AS round_count
      FROM courses c ORDER BY c.name COLLATE NOCASE`).all();
    const isAdmin = db.prepare('SELECT role FROM users WHERE id = ?').get(req.session.userId)?.role === 'admin';
    res.json(isAdmin ? courses : courses.map(({ round_count, ...c }) => c));
  });

  // Admin course management (add / edit / delete)
  router.post('/', adminOnly, (req, res) => {
    const c = parseCourse(req.body);
    if (nameTaken(c.name)) throw new v.HttpError(409, 'A course with that name already exists.');
    const info = db.prepare('INSERT INTO courses (name, city, par, rating, slope) VALUES (@name, @city, @par, @rating, @slope)').run(c);
    res.status(201).json(db.prepare('SELECT * FROM courses WHERE id = ?').get(info.lastInsertRowid));
  });

  // Editing a course only affects rounds logged after the edit. Old rounds keep their snapshot.
  router.put('/:id', adminOnly, (req, res) => {
    const id = v.id(req.params.id);
    if (!id || !db.prepare('SELECT 1 FROM courses WHERE id = ?').get(id)) throw new v.HttpError(404, 'Course not found.');
    const c = parseCourse(req.body);
    if (nameTaken(c.name, id)) throw new v.HttpError(409, 'A course with that name already exists.');
    db.prepare('UPDATE courses SET name = @name, city = @city, par = @par, rating = @rating, slope = @slope WHERE id = @id').run({ ...c, id });
    res.json(db.prepare('SELECT * FROM courses WHERE id = ?').get(id));
  });

  // Rounds at a deleted course stay in history (course_id becomes NULL, snapshot kept).
  router.delete('/:id', adminOnly, (req, res) => {
    const info = db.prepare('DELETE FROM courses WHERE id = ?').run(v.id(req.params.id));
    if (info.changes === 0) throw new v.HttpError(404, 'Course not found.');
    res.json({ deleted: true });
  });

  return router;
};
