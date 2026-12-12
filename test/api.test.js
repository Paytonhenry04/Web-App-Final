// End-to-end API tests. Each run starts the real app on a random port with an in-memory database.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');

const quiet = { warn() {}, error() {}, log() {} };

async function startServer(options = {}) {
  const app = createApp({ dbFile: ':memory:', authRateLimit: 1000, logger: quiet, ...options });
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  return { app, db: app.locals.db, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

// Tiny browser-like client: keeps the session cookie and CSRF token between requests.
class Client {
  constructor(base) { this.base = base; this.cookie = ''; this.csrf = ''; }

  async req(method, path, body, { csrf = true, rawBody } = {}) {
    const headers = {};
    if (this.cookie) headers.Cookie = this.cookie;
    if (body !== undefined || rawBody !== undefined) headers['Content-Type'] = 'application/json';
    if (csrf && method !== 'GET') headers['X-CSRF-Token'] = this.csrf;
    const res = await fetch(this.base + path, {
      method, headers, body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body))
    });
    const setCookie = res.headers.getSetCookie();
    if (setCookie.length) this.cookie = setCookie[0].split(';')[0];
    const isJson = (res.headers.get('content-type') || '').includes('application/json');
    return { status: res.status, headers: res.headers, setCookie, body: isJson ? await res.json() : await res.text() };
  }

  get(path) { return this.req('GET', path); }
  post(path, body, opts) { return this.req('POST', path, body, opts); }
  put(path, body, opts) { return this.req('PUT', path, body, opts); }
  del(path, opts) { return this.req('DELETE', path, undefined, opts); }

  async init() {
    const r = await this.get('/api/session');
    this.csrf = r.body.csrfToken;
    return r;
  }

  async auth(mode, username, password) {
    if (!this.csrf) await this.init();
    const r = await this.post(`/api/auth/${mode}`, { username, password });
    if (r.body.csrfToken) this.csrf = r.body.csrfToken;
    return r;
  }
}

let srv;
let admin;
let course;      // rating 72.0 / slope 113, so differential = score - 72
let course2;

test.before(async () => {
  srv = await startServer();
  admin = new Client(srv.base);
  await admin.auth('login', 'admin', 'Admin123!');
  course = (await admin.post('/api/courses', { name: 'Test Links', city: 'Testville', par: 72, rating: 72.0, slope: 113 })).body;
  course2 = (await admin.post('/api/courses', { name: 'Second Course', par: 70, rating: 69.5, slope: 120 })).body;
});
test.after(() => srv.close());

const newUser = async (name) => {
  const c = new Client(srv.base);
  const r = await c.auth('register', name, 'Password1');
  assert.equal(r.status, 201);
  return c;
};
const roundBody = (over = {}) => ({ courseId: course.id, playedOn: '2026-06-01', score: 85, putts: 32, fairwaysHit: 7, gir: 6, notes: '', ...over });

// ---------------- Register, login, logout ----------------

test('F1 register: rejects bad usernames and weak passwords', async () => {
  const c = new Client(srv.base);
  await c.init();
  for (const [username, password] of [['ab', 'Password1'], ['bad name!', 'Password1'], ['gooduser', 'short1'], ['gooduser', 'nonumbers'], ['', '']]) {
    const r = await c.post('/api/auth/register', { username, password });
    assert.equal(r.status, 400, `${username}/${password} should be rejected`);
    assert.ok(r.body.error);
  }
});

test('F1 register: creates a user, hashes the password, blocks duplicates (case-insensitive)', async () => {
  const c = new Client(srv.base);
  const r = await c.auth('register', 'Tiger_W', 'Password1');
  assert.equal(r.status, 201);
  assert.equal(r.body.user.username, 'Tiger_W');
  assert.equal(r.body.user.role, 'user');
  const stored = srv.db.prepare('SELECT password_hash FROM users WHERE username = ?').get('Tiger_W');
  assert.match(stored.password_hash, /^\$2[aby]\$12\$/);
  assert.notEqual(stored.password_hash, 'Password1');

  const dup = await new Client(srv.base).auth('register', 'tiger_w', 'Password1');
  assert.equal(dup.status, 409);
});

test('F2 login: wrong password and unknown user get the same 401 message', async () => {
  await newUser('loginuser');
  const wrong = await new Client(srv.base).auth('login', 'loginuser', 'WrongPass1');
  const unknown = await new Client(srv.base).auth('login', 'nobody_here', 'WrongPass1');
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrong.body.error, unknown.body.error);
});

test('F2 login: succeeds and issues a new session id (prevents session fixation)', async () => {
  const c = new Client(srv.base);
  await c.init();
  const before = c.cookie;
  const r = await c.auth('login', 'loginuser', 'Password1');
  assert.equal(r.status, 200);
  assert.notEqual(c.cookie, before);
  assert.equal((await c.get('/api/rounds')).status, 200);
});

test('F3 logout: ends the session so protected routes return 401', async () => {
  const c = await newUser('logoutuser');
  assert.equal((await c.get('/api/rounds')).status, 200);
  assert.equal((await c.post('/api/auth/logout')).status, 200);
  assert.equal((await c.get('/api/rounds')).status, 401);
});

// ---------------- Role-based access control ----------------

test('F4 RBAC: regular users are blocked from admin routes', async () => {
  const c = await newUser('regular');
  assert.equal((await c.get('/api/admin/users')).status, 403);
  assert.equal((await c.post('/api/courses', { name: 'Nope', par: 72, rating: 72, slope: 113 })).status, 403);
  assert.equal((await c.del(`/api/courses/${course.id}`)).status, 403);
  const courses = (await c.get('/api/courses')).body;
  assert.ok(courses.length >= 2);
  assert.equal(courses[0].round_count, undefined, 'usage counts are admin-only');
});

test('F4 RBAC: admin can promote and demote, and demotion takes effect immediately', async () => {
  const c = await newUser('promoteme');
  const id = (await c.get('/api/session')).body.user.id;
  assert.equal((await admin.put(`/api/admin/users/${id}/role`, { role: 'admin' })).status, 200);
  assert.equal((await c.get('/api/admin/users')).status, 200);
  assert.equal((await admin.put(`/api/admin/users/${id}/role`, { role: 'user' })).status, 200);
  assert.equal((await c.get('/api/admin/users')).status, 403, 'same session loses admin access');
});

test('F4 RBAC: guards against bad role changes', async () => {
  const adminId = (await admin.get('/api/session')).body.user.id;
  assert.equal((await admin.put(`/api/admin/users/${adminId}/role`, { role: 'user' })).status, 400);
  assert.equal((await admin.put('/api/admin/users/2/role', { role: 'superuser' })).status, 400);
  assert.equal((await admin.put('/api/admin/users/99999/role', { role: 'admin' })).status, 404);
});

// ---------------- Profile ----------------

test('F5 profile: view and update bio and home course, with validation', async () => {
  const c = await newUser('profileuser');
  let r = await c.put('/api/me', { bio: '  Weekend hacker  ', homeCourseId: course.id });
  assert.equal(r.status, 200);
  assert.equal(r.body.bio, 'Weekend hacker');
  assert.equal(r.body.homeCourseName, 'Test Links');

  r = (await c.get('/api/session')).body.user;
  assert.equal(r.homeCourseId, course.id);

  assert.equal((await c.put('/api/me', { bio: 'x'.repeat(201) })).status, 400);
  assert.equal((await c.put('/api/me', { bio: '', homeCourseId: 99999 })).status, 400);
  assert.equal((await c.put('/api/me', { bio: '', homeCourseId: null })).status, 200);

  const anon = new Client(srv.base);
  await anon.init();
  assert.equal((await anon.put('/api/me', { bio: 'hi' })).status, 401);
});

// ---------------- Create, list, edit, delete rounds ----------------

test('F6 create round: validates every field', async () => {
  const c = await newUser('validator');
  const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const bad = [
    { courseId: null }, { courseId: 99999 }, { playedOn: '' }, { playedOn: '2026-02-30' }, { playedOn: future },
    { score: '' }, { score: 25 }, { score: 85.5 }, { putts: 90, score: 85 }, { fairwaysHit: 15 }, { gir: 19 },
    { notes: 'x'.repeat(501) }, { score: 'eighty' }
  ];
  for (const over of bad) {
    const r = await c.post('/api/rounds', roundBody(over));
    assert.equal(r.status, 400, `should reject ${JSON.stringify(over)}`);
  }
  assert.equal((await c.get('/api/rounds')).body.rounds.length, 0);
});

test('F6 + F7 create and list: newest first, differential included, empty state data', async () => {
  const c = await newUser('lister');
  const empty = (await c.get('/api/rounds')).body;
  assert.deepEqual(empty.rounds, []);
  assert.equal(empty.stats.rounds, 0);
  assert.equal(empty.stats.avgScore, null);

  const r1 = await c.post('/api/rounds', roundBody({ playedOn: '2026-05-01', score: 90, putts: '', fairwaysHit: '', gir: '' }));
  assert.equal(r1.status, 201);
  assert.equal(r1.body.differential, 18.0);
  assert.equal(r1.body.putts, null);
  await c.post('/api/rounds', roundBody({ playedOn: '2026-05-10', score: 84 }));

  const list = (await c.get('/api/rounds')).body.rounds;
  assert.deepEqual(list.map((r) => r.score), [84, 90]);
  assert.equal(list[0].course_name, 'Test Links');
});

test('F8 edit round: updates own round, cannot touch another user\'s', async () => {
  const owner = await newUser('owner1');
  const other = await newUser('intruder1');
  const r = (await owner.post('/api/rounds', roundBody())).body;

  const edited = await owner.put(`/api/rounds/${r.id}`, roundBody({ courseId: course2.id, score: 79, notes: 'Best round ever' }));
  assert.equal(edited.status, 200);
  assert.equal(edited.body.score, 79);
  assert.equal(edited.body.course_name, 'Second Course');

  assert.equal((await other.put(`/api/rounds/${r.id}`, roundBody({ score: 150 }))).status, 404);
  assert.equal((await owner.put('/api/rounds/abc', roundBody())).status, 404);
  assert.equal((await owner.put(`/api/rounds/${r.id}`, roundBody({ score: 999 }))).status, 400);
});

test('F9 delete round: owner only, second delete is 404', async () => {
  const owner = await newUser('owner2');
  const other = await newUser('intruder2');
  const r = (await owner.post('/api/rounds', roundBody())).body;
  assert.equal((await other.del(`/api/rounds/${r.id}`)).status, 404);
  assert.equal((await owner.del(`/api/rounds/${r.id}`)).status, 200);
  assert.equal((await owner.del(`/api/rounds/${r.id}`)).status, 404);
});

// ---------------- Filters and stats ----------------

test('F10 + F11 + F12 filters by course and date range, stats follow the filters', async () => {
  const c = await newUser('filterer');
  await c.post('/api/rounds', roundBody({ playedOn: '2026-03-01', score: 80, putts: 30, fairwaysHit: 7, gir: 9 }));
  await c.post('/api/rounds', roundBody({ playedOn: '2026-04-01', score: 90, putts: 34, fairwaysHit: 14, gir: 9 }));
  await c.post('/api/rounds', roundBody({ courseId: course2.id, playedOn: '2026-04-15', score: 100, putts: '', fairwaysHit: '', gir: '' }));

  let r = (await c.get(`/api/rounds?course=${course.id}`)).body;
  assert.equal(r.rounds.length, 2);
  assert.equal(r.stats.avgScore, 85);
  assert.equal(r.stats.bestScore, 80);
  assert.equal(r.stats.avgPutts, 32);
  assert.equal(r.stats.fairwayPct, 75);  // 21 of 28
  assert.equal(r.stats.girPct, 50);      // 18 of 36

  r = (await c.get('/api/rounds?from=2026-04-01&to=2026-04-30')).body;
  assert.deepEqual(r.rounds.map((x) => x.score), [100, 90]);

  r = (await c.get('/api/rounds')).body;
  assert.equal(r.stats.rounds, 3);
  assert.equal(r.stats.avgPutts, 32, 'blank stats are ignored, not counted as zero');

  assert.equal((await c.get('/api/rounds?from=2026-05-01&to=2026-04-01')).status, 400);
  assert.equal((await c.get('/api/rounds?from=not-a-date')).status, 400);
  assert.equal((await c.get('/api/rounds?course=1%20OR%201=1')).status, 400);
  assert.equal((await c.get('/api/rounds?from=2027-01-01')).body.rounds.length, 0);
});

// ---------------- Handicap ----------------

test('F13 handicap: needs 3 rounds, then follows the WHS table', async () => {
  const c = await newUser('handicapper');
  let h = (await c.get('/api/rounds/handicap')).body;
  assert.equal(h.index, null);
  assert.equal(h.needed, 3);

  const scores = [80, 82, 84, 86, 88];
  for (const [i, score] of scores.entries()) {
    await c.post('/api/rounds', roundBody({ playedOn: `2026-07-0${i + 1}`, score }));
    if (i === 2) assert.equal((await c.get('/api/rounds/handicap')).body.index, 6.0); // 8 - 2.0
  }
  h = (await c.get('/api/rounds/handicap')).body;
  assert.equal(h.index, 8.0); // 5 rounds: lowest 1, no adjustment
  assert.equal(h.counted, 5);
});

test('F13 handicap: old rounds keep their course snapshot after admin edits or deletes the course', async () => {
  const tmp = (await admin.post('/api/courses', { name: 'Temp Course', par: 72, rating: 70.0, slope: 113 })).body;
  const c = await newUser('snapshotter');
  const r = (await c.post('/api/rounds', roundBody({ courseId: tmp.id, score: 80 }))).body;
  assert.equal(r.differential, 10.0);

  await admin.put(`/api/courses/${tmp.id}`, { name: 'Temp Course', par: 72, rating: 75.0, slope: 140 });
  let list = (await c.get('/api/rounds')).body.rounds;
  assert.equal(list[0].differential, 10.0, 'course edit does not rewrite history');

  assert.equal((await admin.del(`/api/courses/${tmp.id}`)).status, 200);
  list = (await c.get('/api/rounds')).body.rounds;
  assert.equal(list.length, 1);
  assert.equal(list[0].course_id, null);
  assert.equal(list[0].course_name, 'Temp Course');

  const edited = await c.put(`/api/rounds/${r.id}`, roundBody({ courseId: null, score: 78 }));
  assert.equal(edited.status, 200, 'round at a deleted course can still be edited');
  assert.equal(edited.body.differential, 8.0);
});

// ---------------- Export ----------------

test('F14 export: CSV download with headers, and spreadsheet formula injection neutralized', async () => {
  const c = await newUser('exporter');
  await c.post('/api/rounds', roundBody({ notes: '=HYPERLINK("http://evil.example","click")' }));
  await c.post('/api/rounds', roundBody({ playedOn: '2026-06-02', notes: 'Said "nice shot", then shanked it' }));

  const r = await c.get('/api/rounds/export.csv');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.match(r.headers.get('content-disposition'), /attachment; filename="teesheet-rounds.csv"/);
  const lines = r.body.trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^Date,Course,Par,Rating,Slope,Score,Differential/);
  assert.ok(r.body.includes(`"'=HYPERLINK(""http://evil.example"",""click"")"`));
  assert.ok(r.body.includes('"Said ""nice shot"", then shanked it"'));

  const anon = new Client(srv.base);
  assert.equal((await anon.get('/api/rounds/export.csv')).status, 401);
});

// ---------------- Admin course management ----------------

test('F15 admin courses: create, validate, prevent duplicate names, edit, delete', async () => {
  let r = await admin.post('/api/courses', { name: 'Admin Test GC', city: 'Corona, CA', par: 71, rating: 70.44, slope: 125 });
  assert.equal(r.status, 201);
  assert.equal(r.body.rating, 70.4, 'rating rounded to one decimal');
  const id = r.body.id;

  for (const bad of [
    { name: '', par: 72, rating: 72, slope: 113 },
    { name: 'X', par: 72, rating: 72, slope: 113 },
    { name: 'Bad Par', par: 100, rating: 72, slope: 113 },
    { name: 'Bad Slope', par: 72, rating: 72, slope: 200 },
    { name: 'Bad Rating', par: 72, rating: 'abc', slope: 113 }
  ]) {
    assert.equal((await admin.post('/api/courses', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await admin.post('/api/courses', { name: 'admin test gc', par: 72, rating: 72, slope: 113 })).status, 409);

  r = await admin.put(`/api/courses/${id}`, { name: 'Admin Test GC', city: 'Corona, CA', par: 72, rating: 71.0, slope: 130 });
  assert.equal(r.status, 200);
  assert.equal(r.body.slope, 130);
  assert.equal((await admin.put('/api/courses/99999', { name: 'Ghost', par: 72, rating: 72, slope: 113 })).status, 404);

  assert.equal((await admin.del(`/api/courses/${id}`)).status, 200);
  assert.equal((await admin.del(`/api/courses/${id}`)).status, 404);
});

// ---------------- Web security ----------------

test('Security: state-changing requests without a valid CSRF token are rejected', async () => {
  const c = await newUser('csrfuser');
  assert.equal((await c.post('/api/rounds', roundBody(), { csrf: false })).status, 403);
  c.csrf = 'a'.repeat(64);
  assert.equal((await c.post('/api/rounds', roundBody())).status, 403);
  const fresh = new Client(srv.base);
  assert.equal((await fresh.post('/api/auth/login', { username: 'admin', password: 'Admin123!' }, { csrf: false })).status, 403);
});

test('Security: SQL injection attempts are treated as plain data', async () => {
  const c = new Client(srv.base);
  assert.equal((await c.auth('login', "admin' --", 'anything')).status, 401);
  assert.equal((await c.auth('login', "' OR '1'='1", "' OR '1'='1")).status, 401);

  const u = await newUser('sqli_user');
  const evil = "'); DROP TABLE rounds; --";
  const r = await u.post('/api/rounds', roundBody({ notes: evil }));
  assert.equal(r.status, 201);
  assert.equal(r.body.notes, evil);
  assert.ok(srv.db.prepare("SELECT name FROM sqlite_master WHERE name = 'rounds'").get());
});

test('Security: script payloads are stored as text and served as JSON, never HTML', async () => {
  const u = await newUser('xss_user');
  const payload = '<img src=x onerror=alert(1)><script>alert(1)</script>';
  await u.post('/api/rounds', roundBody({ notes: payload }));
  const r = await u.get('/api/rounds');
  assert.match(r.headers.get('content-type'), /application\/json/);
  assert.equal(r.body.rounds[0].notes, payload);
});

test('Security: headers, CSP and cookie flags are set', async () => {
  const c = new Client(srv.base);
  const r = await c.get('/api/session');
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-powered-by'), null);
  const cookie = r.setCookie.join(';');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
});

test('Security: login is rate limited', async () => {
  const limited = await startServer({ authRateLimit: 3 });
  try {
    const c = new Client(limited.base);
    await c.init();
    const statuses = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await c.post('/api/auth/login', { username: 'admin', password: 'nope' })).status);
    assert.deepEqual(statuses, [401, 401, 401, 429]);
  } finally {
    limited.close();
  }
});

test('Security: production refuses to start with weak or missing secrets', () => {
  assert.throws(() => createApp({ dbFile: ':memory:', isProd: true, sessionSecret: 'short', logger: quiet }), /SESSION_SECRET/);
  const saved = process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;
  try {
    assert.throws(() => createApp({ dbFile: ':memory:', isProd: true, sessionSecret: 'x'.repeat(40), logger: quiet }), /ADMIN_PASSWORD/);
  } finally {
    if (saved !== undefined) process.env.ADMIN_PASSWORD = saved;
  }
});

test('Errors: unknown API routes, bad JSON and oversized bodies return clean JSON errors', async () => {
  const c = await newUser('errors_user');
  const notFound = await c.get('/api/does-not-exist');
  assert.equal(notFound.status, 404);
  assert.equal(notFound.body.error, 'Not found.');
  const badJson = await c.req('POST', '/api/rounds', undefined, { rawBody: '{"score": 8' });
  assert.equal(badJson.status, 400);
  assert.match(badJson.body.error, /valid JSON/);
  const huge = await c.post('/api/rounds', roundBody({ notes: 'x'.repeat(30000) }));
  assert.equal(huge.status, 413);
});

test('Frontend is served with no inline scripts', async () => {
  const c = new Client(srv.base);
  const r = await c.get('/');
  assert.equal(r.status, 200);
  assert.match(r.body, /<script src="app.js"><\/script>/);
  assert.doesNotMatch(r.body, /\son[a-z]+="/i, 'no inline event handlers');
});
