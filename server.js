require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');

const { openDb } = require('./src/db');
const SqliteSessionStore = require('./src/sessionStore');
const { csrfProtection } = require('./src/middleware');
const { HttpError } = require('./src/validate');

const SESSION_COOKIE = 'teesheet.sid';

function createApp({
  dbFile = process.env.DB_FILE || path.join(__dirname, 'teesheet.db'),
  isProd = process.env.NODE_ENV === 'production',
  sessionSecret = process.env.SESSION_SECRET,
  authRateLimit = Number(process.env.AUTH_RATE_LIMIT) || 10,
  logger = console
} = {}) {
  if (!sessionSecret || sessionSecret.length < 32) {
    if (isProd) throw new Error('SESSION_SECRET must be set to at least 32 characters in production.');
    sessionSecret = 'dev-only-secret-do-not-use-in-production-0123456789';
  }

  const db = openDb(dbFile, { isProd, logger });
  const app = express();
  app.set('sessionCookieName', SESSION_COOKIE);
  if (isProd) app.set('trust proxy', 1); // Render/Railway/Heroku terminate HTTPS at a proxy

  // Security headers. The CSP only allows scripts and styles from this site, so injected
  // inline scripts won't run even if something slipped past escaping.
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        'script-src': ["'self'"],
        'style-src': ["'self'"],
        'img-src': ["'self'", 'data:'],
        'upgrade-insecure-requests': isProd ? [] : null
      }
    }
  }));
  app.use(express.json({ limit: '20kb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  app.use(session({
    name: SESSION_COOKIE,
    secret: sessionSecret,
    store: new SqliteSessionStore(db),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'strict',
      secure: isProd,
      maxAge: 1000 * 60 * 60 * 24 * 7
    }
  }));

  app.use('/api', csrfProtection);
  app.use('/api', require('./src/routes/auth')(db, { authRateLimit }));
  app.use('/api/rounds', require('./src/routes/rounds')(db));
  app.use('/api/courses', require('./src/routes/courses')(db));
  app.use('/api/admin', require('./src/routes/admin')(db));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  // One place that turns errors into safe JSON. Internal details are logged, never sent to the browser.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Request body must be valid JSON.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
    logger.error(err);
    res.status(500).json({ error: 'Something went wrong on our end. Please try again.' });
  });

  app.locals.db = db;
  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const app = createApp();
  app.listen(port, () => console.log(`TeeSheet running at http://localhost:${port}`));
}

module.exports = { createApp };
