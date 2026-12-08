const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS courses (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    city        TEXT NOT NULL DEFAULT '',
    par         INTEGER NOT NULL,
    rating      REAL NOT NULL,
    slope       INTEGER NOT NULL,
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS users (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    username        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash   TEXT NOT NULL,
    role            TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    bio             TEXT NOT NULL DEFAULT '',
    home_course_id  INTEGER REFERENCES courses(id) ON DELETE SET NULL,
    created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  -- Course name, rating, slope and par are copied onto each round when it is saved.
  -- That keeps old handicap differentials correct if an admin edits or deletes the course later.
  CREATE TABLE IF NOT EXISTS rounds (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id     INTEGER REFERENCES courses(id) ON DELETE SET NULL,
    course_name   TEXT NOT NULL,
    course_par    INTEGER NOT NULL,
    course_rating REAL NOT NULL,
    course_slope  INTEGER NOT NULL,
    played_on     TEXT NOT NULL,
    score         INTEGER NOT NULL,
    putts         INTEGER,
    fairways_hit  INTEGER,
    gir           INTEGER,
    notes         TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_rounds_user_date ON rounds(user_id, played_on DESC);

  CREATE TABLE IF NOT EXISTS sessions (
    sid      TEXT PRIMARY KEY,
    sess     TEXT NOT NULL,
    expires  INTEGER NOT NULL
  );
`;

// Fictional sample courses so a fresh install has something to pick from.
const SAMPLE_COURSES = [
  ['Pine Hollow Golf Club', 'Riverside, CA', 72, 71.8, 128],
  ['Desert Canyon Links', 'Palm Desert, CA', 71, 70.2, 122],
  ['Mission Valley Muni', 'San Diego, CA', 70, 68.9, 115],
  ['Ocean Bluff Country Club', 'Ventura, CA', 72, 73.4, 135]
];

function openDb(file, { isProd = false, seedCourses = true, logger = console } = {}) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);

  const hasAdmin = db.prepare("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").get();
  if (!hasAdmin) {
    const username = process.env.ADMIN_USERNAME || 'admin';
    let password = process.env.ADMIN_PASSWORD;
    if (!password) {
      if (isProd) throw new Error('ADMIN_PASSWORD must be set in production to create the first admin account.');
      password = 'Admin123!';
      logger.warn(`[setup] Created default admin "${username}" / "${password}". Set ADMIN_PASSWORD in .env for anything real.`);
    }
    db.prepare("INSERT INTO users (username, password_hash, role, bio) VALUES (?, ?, 'admin', 'Course administrator')")
      .run(username, bcrypt.hashSync(password, 12));
  }

  const courseCount = db.prepare('SELECT COUNT(*) AS n FROM courses').get().n;
  if (seedCourses && courseCount === 0) {
    const insert = db.prepare('INSERT INTO courses (name, city, par, rating, slope) VALUES (?, ?, ?, ?, ?)');
    db.transaction(() => SAMPLE_COURSES.forEach((c) => insert.run(...c)))();
  }

  return db;
}

module.exports = { openDb };
