# TeeSheet

A full-stack golf round tracker. Log your rounds, filter your history, see your stats, and get an estimated handicap index that updates after every round. Admins manage the course list (par, course rating, slope) and user roles.

Built with **Node.js, Express, SQLite (better-sqlite3) and vanilla HTML/CSS/JS**. No frontend framework and no build step.

## Quick start

```bash
npm install
cp .env.example .env        # then set SESSION_SECRET (and ADMIN_PASSWORD if you want)
npm start                   # http://localhost:3000
```

On first run the app creates an admin account (`admin` / `Admin123!` in development unless you set `ADMIN_PASSWORD`) and four sample courses so you can log a round right away.

Run the test suite (32 automated tests covering every feature and the security checks):

```bash
npm test
```

## Features

| # | Feature | Where |
|---|---------|-------|
| 1 | **Registration** with username/password rules and duplicate checks | `POST /api/auth/register` |
| 2 | **Login** with secure session cookie | `POST /api/auth/login` |
| 3 | **Logout** (session destroyed server-side) | `POST /api/auth/logout` |
| 4 | **Role-based access control** (golfer / admin), with an admin panel to promote and demote users | `/api/admin/users` |
| 5 | **Profile** view and update (bio, home course that pre-fills new rounds) | `PUT /api/me` |
| 6 | **Log a round** (course, date, score, putts, fairways, GIR, notes) | `POST /api/rounds` |
| 7 | **Round history**, newest first, with empty states | `GET /api/rounds` |
| 8 | **Edit a round** | `PUT /api/rounds/:id` |
| 9 | **Delete a round** with a confirmation dialog | `DELETE /api/rounds/:id` |
| 10 | **Filter by course** | `GET /api/rounds?course=` |
| 11 | **Filter by date range** | `GET /api/rounds?from=&to=` |
| 12 | **Stats dashboard**: rounds, scoring average, best score, average putts, fairway %, GIR % (follows the active filters) | `GET /api/rounds` |
| 13 | **Handicap index estimate** using the World Handicap System table (best X of last 20 differentials) | `GET /api/rounds/handicap` |
| 14 | **Export rounds to CSV** | `GET /api/rounds/export.csv` |
| 15 | **Admin course management**: add, edit, delete courses with par, rating and slope | `/api/courses` |

### How the handicap estimate works

Each round gets a score differential: `(113 / slope) × (score − course rating)`. The app takes your 20 most recent rounds and averages the lowest few, based on how many rounds you have (3 rounds uses the lowest 1 minus 2.0, 20 rounds uses the lowest 8, and so on, per the WHS table). It needs at least 3 rounds. It's labeled an *estimate* because it uses gross scores instead of the official net double bogey adjustment.

Each round saves a copy of the course's name, par, rating and slope when it's logged. That way, if an admin edits or deletes a course later, your old differentials and history don't change.

## Security

- Passwords hashed with bcrypt (cost 12).
- Session cookies are `HttpOnly`, `SameSite=Strict`, and `Secure` in production. The session ID is regenerated on login to prevent session fixation.
- `requireAuth` / `requireAdmin` middleware; the admin role is re-checked from the database on every request.
- All SQL queries are parameterized, and all user-supplied text is escaped before rendering.
- Helmet headers with a strict Content Security Policy (no inline scripts).
- CSRF token required on every write request, and rate limiting on login and register.
- Users can only see or change their own rounds.
- CSV export is protected against spreadsheet formula injection.
- Secrets live in `.env`; the app refuses to start in production without them. Error responses never include stack traces.

## Interface and accessibility

- Responsive CSS Grid layout for phone, tablet and desktop. On small screens tables become stacked cards, so nothing scrolls sideways.
- Loading bar, "Saving…" button states, toast notifications, inline form errors, a confirmation dialog for deletes, and empty states with a next step.
- Semantic landmarks, a skip link, labels on every field, ARIA live regions, keyboard-operable tabs and dialog, visible focus rings, and reduced-motion support.

## Project structure

```
teesheet/
├── server.js               App setup: security middleware, sessions, routes, error handling
├── src/
│   ├── db.js               Schema, first admin, sample courses
│   ├── handicap.js         Differential + WHS handicap index math
│   ├── middleware.js       requireAuth, requireAdmin, CSRF protection
│   ├── sessionStore.js     SQLite-backed session store
│   ├── validate.js         Input validation helpers
│   └── routes/
│       ├── auth.js         Register, log in, log out, profile
│       ├── rounds.js       Rounds, filters, stats, handicap, CSV export
│       ├── courses.js      Course management (admin)
│       └── admin.js        User role management (admin)
├── public/
│   ├── index.html          Semantic, accessible markup
│   ├── styles.css          Responsive styles
│   ├── app.js              Frontend logic (no inline handlers, all output escaped)
│   └── favicon.svg
├── test/
│   ├── api.test.js         End-to-end API tests for every feature + security
│   └── handicap.test.js    Unit tests for the handicap math
├── .env.example
└── package.json
```

## Deploying (HTTPS)

Any Node host works. Here's Render, which has a free tier and gives you HTTPS automatically:

1. Push this repo to GitHub.
2. On [render.com](https://render.com), create a **Web Service** from the repo.
3. Build command: `npm install`. Start command: `npm start`.
4. Add environment variables: `NODE_ENV=production`, `SESSION_SECRET` (48+ random characters), `ADMIN_PASSWORD` (a strong password).
5. For data that survives redeploys, add a persistent disk mounted at `/data` and set `DB_FILE=/data/teesheet.db`.

The app trusts the host's HTTPS proxy in production, so secure cookies work out of the box.
