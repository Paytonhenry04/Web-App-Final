const crypto = require('crypto');
const { HttpError } = require('./validate');

// Lets async route handlers pass errors to the Express error handler.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function requireAuth(req, res, next) {
  if (!req.session.userId) return next(new HttpError(401, 'Please log in to continue.'));
  next();
}

// Role is re-read from the database on every admin request, so a demoted admin loses access right away.
function requireAdmin(db) {
  const getRole = db.prepare('SELECT role FROM users WHERE id = ?');
  return (req, res, next) => {
    const user = req.session.userId && getRole.get(req.session.userId);
    if (!user || user.role !== 'admin') return next(new HttpError(403, 'Administrator access required.'));
    next();
  };
}

// CSRF protection: every state-changing request must send the per-session token in a header.
// Other sites can't read the token or set custom headers cross-origin, so forged requests fail.
function issueCsrfToken(req) {
  req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  return req.session.csrfToken;
}

function csrfProtection(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const sent = Buffer.from(String(req.get('X-CSRF-Token') || ''));
  const expected = Buffer.from(String(req.session.csrfToken || ''));
  if (!expected.length || sent.length !== expected.length || !crypto.timingSafeEqual(sent, expected)) {
    return next(new HttpError(403, 'Your session expired. Refresh the page and try again.'));
  }
  next();
}

module.exports = { wrap, requireAuth, requireAdmin, issueCsrfToken, csrfProtection };
