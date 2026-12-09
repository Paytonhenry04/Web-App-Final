const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const v = require('../validate');
const { wrap, requireAuth, issueCsrfToken } = require('../middleware');

// A real hash to compare against when the username doesn't exist, so a failed login
// takes the same time either way and doesn't reveal which usernames are registered.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

module.exports = function authRoutes(db, { authRateLimit }) {
  const router = express.Router();

  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: authRateLimit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many attempts. Please wait a few minutes and try again.' }
  });

  const profileQuery = db.prepare(`
    SELECT u.id, u.username, u.role, u.bio, u.home_course_id AS homeCourseId,
           c.name AS homeCourseName, u.created_at AS createdAt,
           (SELECT COUNT(*) FROM rounds r WHERE r.user_id = u.id) AS roundCount
    FROM users u LEFT JOIN courses c ON c.id = u.home_course_id
    WHERE u.id = ?`);

  // Starts a fresh session after login/register (blocks session fixation) and returns a new CSRF token.
  function startSession(req, user) {
    return new Promise((resolve, reject) => {
      req.session.regenerate((err) => {
        if (err) return reject(err);
        req.session.userId = user.id;
        const csrfToken = issueCsrfToken(req);
        resolve({ user: profileQuery.get(user.id), csrfToken });
      });
    });
  }

  // Current user (or null) plus a CSRF token. The frontend calls this on page load.
  router.get('/session', (req, res) => {
    const csrfToken = req.session.csrfToken || issueCsrfToken(req);
    const user = req.session.userId ? profileQuery.get(req.session.userId) : null;
    if (req.session.userId && !user) req.session.userId = null; // account was deleted
    res.json({ user: user || null, csrfToken });
  });

  // Registration
  router.post('/auth/register', limiter, wrap(async (req, res) => {
    const username = v.text(req.body.username, 'Username', { min: 3, max: 25, required: true });
    if (!/^[a-zA-Z0-9_]+$/.test(username)) {
      throw new v.HttpError(400, 'Username can only use letters, numbers and underscores.');
    }
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (password.length < 8 || password.length > 72) {
      throw new v.HttpError(400, 'Password must be 8–72 characters.');
    }
    if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      throw new v.HttpError(400, 'Password needs at least one letter and one number.');
    }
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      throw new v.HttpError(409, 'That username is already taken.');
    }
    const hash = await bcrypt.hash(password, 12);
    const info = db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'user')").run(username, hash);
    res.status(201).json(await startSession(req, { id: info.lastInsertRowid }));
  }));

  // Login
  router.post('/auth/login', limiter, wrap(async (req, res) => {
    const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (!username || !password) throw new v.HttpError(400, 'Username and password are required.');

    const user = db.prepare('SELECT id, password_hash FROM users WHERE username = ?').get(username);
    const valid = await bcrypt.compare(password.slice(0, 72), user ? user.password_hash : DUMMY_HASH);
    if (!user || !valid) throw new v.HttpError(401, 'Invalid username or password.');
    res.json(await startSession(req, user));
  }));

  // Logout
  router.post('/auth/logout', (req, res, next) => {
    req.session.destroy((err) => {
      if (err) return next(err);
      res.clearCookie(req.app.get('sessionCookieName'));
      res.json({ message: 'Logged out.' });
    });
  });

  // Profile update (bio and home course)
  router.put('/me', requireAuth, (req, res) => {
    const bio = v.text(req.body.bio, 'Bio', { max: 200 });
    let homeCourseId = null;
    if (req.body.homeCourseId !== undefined && req.body.homeCourseId !== null && req.body.homeCourseId !== '') {
      homeCourseId = v.id(req.body.homeCourseId);
      if (!homeCourseId || !db.prepare('SELECT 1 FROM courses WHERE id = ?').get(homeCourseId)) {
        throw new v.HttpError(400, 'Pick a course from the list.');
      }
    }
    db.prepare('UPDATE users SET bio = ?, home_course_id = ? WHERE id = ?').run(bio, homeCourseId, req.session.userId);
    res.json(profileQuery.get(req.session.userId));
  });

  return router;
};
