const express = require('express');
const v = require('../validate');
const { requireAdmin } = require('../middleware');

// Role-based access control, admin side (view users, promote / demote)
module.exports = function adminRoutes(db) {
  const router = express.Router();
  router.use(requireAdmin(db));

  router.get('/users', (req, res) => {
    const users = db.prepare(`
      SELECT u.id, u.username, u.role, u.created_at AS createdAt,
             (SELECT COUNT(*) FROM rounds r WHERE r.user_id = u.id) AS roundCount
      FROM users u ORDER BY u.id`).all();
    res.json(users);
  });

  router.put('/users/:id/role', (req, res) => {
    const id = v.id(req.params.id);
    const { role } = req.body;
    if (!['user', 'admin'].includes(role)) throw new v.HttpError(400, 'Role must be "user" or "admin".');
    if (id === req.session.userId) throw new v.HttpError(400, "You can't change your own role.");
    const info = db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
    if (info.changes === 0) throw new v.HttpError(404, 'User not found.');
    res.json({ id, role });
  });

  return router;
};
