'use strict';

/* ============================================================
   TeeSheet frontend. No inline handlers (the CSP blocks them),
   and every piece of user text goes through escapeHTML().
   ============================================================ */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  user: null,
  csrfToken: '',
  courses: [],
  rounds: new Map(),
  authMode: 'login'
};

// ---------- Helpers ----------

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

function todayISO() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function formatDate(iso) {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function toPar(score, par) {
  const diff = score - par;
  return diff === 0 ? 'E' : diff > 0 ? `+${diff}` : String(diff);
}

let toastTimer;
function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = isError ? 'toast error' : 'toast';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), isError ? 5000 : 3000);
}

function setFormError(form, message) {
  const box = $('.form-error', form);
  box.textContent = message || '';
  box.classList.toggle('hidden', !message);
}

// Disables a button and swaps its label while a request is running.
async function withBusy(button, busyLabel, fn) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = busyLabel;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

function confirmDialog(message, okLabel = 'Delete') {
  const dialog = $('#confirm-dialog');
  $('#confirm-message').textContent = message;
  $('#confirm-ok').textContent = okLabel;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
  });
}

// ---------- API wrapper (loading bar, CSRF header, friendly errors) ----------

let pending = 0;
async function api(url, { method = 'GET', body } = {}) {
  pending += 1;
  $('#loading-bar').classList.remove('hidden');
  try {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['X-CSRF-Token'] = state.csrfToken;

    let res;
    try {
      res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
    } catch {
      throw new Error("Can't reach the server. Check your connection and try again.");
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && state.user) {
      showAuth();
      throw new Error('Your session ended. Please log in again.');
    }
    if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
    return data;
  } finally {
    pending -= 1;
    if (pending === 0) $('#loading-bar').classList.add('hidden');
  }
}

// ---------- Boot & navigation ----------

async function boot() {
  try {
    const { user, csrfToken } = await api('/api/session');
    state.csrfToken = csrfToken;
    $('#boot-status').classList.add('hidden');
    if (user) enterApp(user);
    else showAuth();
  } catch (err) {
    $('#boot-status').textContent = err.message;
  }
}

function showAuth() {
  state.user = null;
  $$('.view').forEach((v) => v.classList.add('hidden'));
  $('#main-nav').classList.add('hidden');
  $('#user-actions').classList.add('hidden');
  $('#auth-view').classList.remove('hidden');
  $('#auth-username').focus();
}

async function enterApp(user) {
  state.user = user;
  $('#auth-view').classList.add('hidden');
  $('#main-nav').classList.remove('hidden');
  $('#user-actions').classList.remove('hidden');
  $('#user-badge').innerHTML = `Signed in as <strong>${escapeHTML(user.username)}</strong>`;
  $('#admin-nav').classList.toggle('hidden', user.role !== 'admin');
  await loadCourses();
  resetRoundForm();
  showView(viewFromHash(), false);
}

function viewFromHash() {
  const name = location.hash.replace('#', '');
  if (name === 'admin' && state.user?.role === 'admin') return 'admin';
  return name === 'profile' ? 'profile' : 'rounds';
}

function showView(name, moveFocus = true) {
  $$('.view').forEach((v) => v.classList.toggle('hidden', v.id !== `${name}-view`));
  $$('.nav-link').forEach((btn) => {
    if (btn.dataset.view === name) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  if (name === 'rounds') refreshRounds();
  if (name === 'profile') loadProfile();
  if (name === 'admin') loadAdmin();
  if (moveFocus) $('#main').focus();
}

$('#main-nav').addEventListener('click', (e) => {
  const btn = e.target.closest('.nav-link');
  if (btn) showView(btn.dataset.view);
});
$('#logo-link').addEventListener('click', (e) => {
  e.preventDefault();
  if (state.user) showView('rounds');
});
window.addEventListener('hashchange', () => state.user && showView(viewFromHash(), false));

// ---------- Register / Log in ----------

function setAuthMode(mode) {
  state.authMode = mode;
  const isLogin = mode === 'login';
  $$('.tabs [role="tab"]').forEach((tab) => {
    const active = tab.dataset.mode === mode;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  });
  $('#auth-form').setAttribute('aria-labelledby', isLogin ? 'tab-login' : 'tab-register');
  $('#auth-submit').textContent = isLogin ? 'Log in' : 'Create account';
  $('#auth-password').autocomplete = isLogin ? 'current-password' : 'new-password';
  $('#password-hint').classList.toggle('hidden', isLogin);
  setFormError($('#auth-form'), '');
}

$('.tabs').addEventListener('click', (e) => {
  const tab = e.target.closest('[role="tab"]');
  if (tab) setAuthMode(tab.dataset.mode);
});
$('.tabs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const next = state.authMode === 'login' ? 'register' : 'login';
  setAuthMode(next);
  $(`.tabs [data-mode="${next}"]`).focus();
});

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const username = $('#auth-username').value.trim();
  const password = $('#auth-password').value;
  setFormError(form, '');

  if (!username || !password) return setFormError(form, 'Enter a username and password.');
  if (state.authMode === 'register') {
    if (!/^[a-zA-Z0-9_]{3,25}$/.test(username)) return setFormError(form, 'Username must be 3–25 letters, numbers or underscores.');
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      return setFormError(form, 'Password needs 8+ characters with a letter and a number.');
    }
  }

  const isLogin = state.authMode === 'login';
  try {
    const data = await withBusy($('#auth-submit'), isLogin ? 'Logging in…' : 'Creating account…', () =>
      api(`/api/auth/${state.authMode}`, { method: 'POST', body: { username, password } }));
    state.csrfToken = data.csrfToken;
    form.reset();
    toast(isLogin ? `Welcome back, ${data.user.username}!` : 'Account created. Log your first round!');
    enterApp(data.user);
  } catch (err) {
    setFormError(form, err.message);
  }
});

// ---------- Log out ----------

$('#logout-btn').addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } finally {
    location.replace('/');
  }
});

// ---------- Courses (shared by the round form, filters and profile) ----------

async function loadCourses() {
  try {
    state.courses = await api('/api/courses');
  } catch (err) {
    toast(err.message, true);
  }
  renderCourseOptions();
}

function renderCourseOptions() {
  const opts = state.courses
    .map((c) => `<option value="${c.id}">${escapeHTML(c.name)}${c.city ? ` · ${escapeHTML(c.city)}` : ''}</option>`)
    .join('');
  const filter = $('#filter-course');
  const prevFilter = filter.value;
  filter.innerHTML = `<option value="all">All courses</option>${opts}`;
  filter.value = state.courses.some((c) => String(c.id) === prevFilter) ? prevFilter : 'all';

  const roundSelect = $('#round-course');
  const prevRound = roundSelect.value;
  roundSelect.innerHTML = `<option value="">Select a course…</option>${opts}`;
  roundSelect.value = prevRound;

  $('#profile-home').innerHTML = `<option value="">No home course</option>${opts}`;

  const noCourses = state.courses.length === 0;
  $('#round-submit').disabled = noCourses;
  setFormError($('#round-form'), noCourses ? 'No courses yet. An admin needs to add one before rounds can be logged.' : '');
}

// ---------- Rounds, filters, stats, handicap ----------

function filterParams() {
  const params = new URLSearchParams();
  const course = $('#filter-course').value;
  const from = $('#filter-from').value;
  const to = $('#filter-to').value;
  if (course && course !== 'all') params.set('course', course);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  return params;
}

async function refreshRounds() {
  await Promise.all([loadRounds(), loadHandicap()]);
}

async function loadRounds() {
  const params = filterParams();
  try {
    const { rounds, stats } = await api(`/api/rounds?${params}`);
    state.rounds = new Map(rounds.map((r) => [r.id, r]));
    renderStats(stats, params.toString() !== '');
    renderRounds(rounds, params.toString() !== '');
  } catch (err) {
    toast(err.message, true);
  }
}

async function loadHandicap() {
  try {
    const h = await api('/api/rounds/handicap');
    if (h.index === null) {
      $('#hcp-value').textContent = '–';
      $('#hcp-sub').textContent = `Log ${h.needed} more round${h.needed === 1 ? '' : 's'} to get an estimate`;
    } else {
      // A negative index is a "plus" handicap in golf.
      $('#hcp-value').textContent = h.index < 0 ? `+${Math.abs(h.index).toFixed(1)}` : h.index.toFixed(1);
      $('#hcp-sub').textContent = `Best ${h.used} of your last ${h.counted} differentials`;
    }
  } catch (err) {
    toast(err.message, true);
  }
}

function renderStats(s, filtered) {
  const dash = (v, suffix = '') => (v === null || v === undefined ? '–' : `${v}${suffix}`);
  $('#stat-rounds').textContent = s.rounds;
  $('#stat-avg').textContent = dash(s.avgScore);
  $('#stat-best').textContent = dash(s.bestScore);
  $('#stat-putts').textContent = dash(s.avgPutts);
  $('#stat-fir').textContent = dash(s.fairwayPct, '%');
  $('#stat-gir').textContent = dash(s.girPct, '%');
  $('#stats-note').textContent = filtered
    ? 'Stats reflect your current filters. The handicap estimate always uses your latest 20 rounds.'
    : '';
}

function renderRounds(rounds, filtered) {
  const list = $('#round-list');
  $('#round-count').textContent = rounds.length ? `(${rounds.length})` : '';

  if (rounds.length === 0) {
    list.innerHTML = filtered
      ? `<li class="empty-state"><strong>No rounds match these filters.</strong>
           Try a different course or date range.
           <div class="btn-row end"><button type="button" class="btn btn-secondary" data-action="clear-filters">Clear filters</button></div></li>`
      : `<li class="empty-state"><strong>No rounds yet.</strong>Use the form to log your first round and start your handicap estimate.</li>`;
    return;
  }

  list.innerHTML = rounds.map((r) => {
    const chips = [
      `<span class="chip diff" title="Handicap differential">Diff ${r.differential.toFixed(1)}</span>`,
      r.putts !== null ? `<span class="chip">${r.putts} putts</span>` : '',
      r.fairways_hit !== null ? `<span class="chip">${r.fairways_hit}/14 fairways</span>` : '',
      r.gir !== null ? `<span class="chip">${r.gir}/18 GIR</span>` : '',
      r.course_id === null ? '<span class="chip warn">Course removed</span>' : ''
    ].join('');
    const label = `${escapeHTML(r.course_name)} on ${formatDate(r.played_on)}`;
    return `
      <li class="round-item">
        <div class="score-badge" aria-label="Score ${r.score}, ${toPar(r.score, r.course_par)} to par">
          <span class="score">${r.score}</span>
          <span class="to-par">${toPar(r.score, r.course_par)}</span>
        </div>
        <div class="round-body">
          <h3>${escapeHTML(r.course_name)}</h3>
          <p class="round-meta">${formatDate(r.played_on)} · Par ${r.course_par} · ${r.course_rating.toFixed(1)}/${r.course_slope}</p>
          <div class="chips">${chips}</div>
          ${r.notes ? `<p class="round-notes">${escapeHTML(r.notes)}</p>` : ''}
        </div>
        <div class="round-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-action="edit" data-id="${r.id}" aria-label="Edit round at ${label}">Edit</button>
          <button type="button" class="btn btn-danger-ghost btn-sm" data-action="delete" data-id="${r.id}" aria-label="Delete round at ${label}">Delete</button>
        </div>
      </li>`;
  }).join('');
}

// Filters (course + date range)
$('#filter-form').addEventListener('change', () => {
  const from = $('#filter-from');
  const to = $('#filter-to');
  to.min = from.value;
  from.max = to.value || todayISO();
  if (from.value && to.value && from.value > to.value) {
    toast('The start date needs to be on or before the end date.', true);
    return;
  }
  loadRounds();
});
$('#filter-form').addEventListener('submit', (e) => e.preventDefault());
$('#filter-form').addEventListener('reset', () => {
  $('#filter-to').min = '';
  $('#filter-from').max = todayISO();
  setTimeout(loadRounds); // let the browser clear the inputs first
});

$('#round-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  if (btn.dataset.action === 'clear-filters') return $('#filter-form').reset();

  const round = state.rounds.get(Number(btn.dataset.id));
  if (!round) return;
  if (btn.dataset.action === 'edit') startEditRound(round);

  // Delete with confirmation
  if (btn.dataset.action === 'delete') {
    const ok = await confirmDialog(`Delete your ${round.score} at ${round.course_name} on ${formatDate(round.played_on)}? This can't be undone.`);
    if (!ok) return;
    try {
      await api(`/api/rounds/${round.id}`, { method: 'DELETE' });
      if ($('#round-id').value === String(round.id)) resetRoundForm();
      toast('Round deleted.');
      refreshRounds();
    } catch (err) {
      toast(err.message, true);
    }
  }
});

// Create / edit round
function resetRoundForm() {
  const form = $('#round-form');
  form.reset();
  $('#round-id').value = '';
  $('#round-date').value = todayISO();
  $('#round-date').max = todayISO();
  $$('option[data-removed]', form).forEach((o) => o.remove());
  if (state.user?.homeCourseId && state.courses.some((c) => c.id === state.user.homeCourseId)) {
    $('#round-course').value = String(state.user.homeCourseId);
  }
  $('#round-form-heading').textContent = 'Log a round';
  $('#round-submit').textContent = 'Save round';
  $('#round-cancel').classList.add('hidden');
  $('.round-form-card').classList.remove('editing');
  if (state.courses.length) setFormError(form, '');
}

function startEditRound(r) {
  const select = $('#round-course');
  $$('option[data-removed]', select).forEach((o) => o.remove());
  if (r.course_id === null) {
    // Course was deleted by an admin: keep the round's saved course unless the user picks a new one.
    const opt = new Option(`${r.course_name} (removed)`, '');
    opt.dataset.removed = 'true';
    select.add(opt, 1);
    opt.selected = true;
  } else {
    select.value = String(r.course_id);
  }
  $('#round-id').value = r.id;
  $('#round-date').value = r.played_on;
  $('#round-score').value = r.score;
  $('#round-putts').value = r.putts ?? '';
  $('#round-fir').value = r.fairways_hit ?? '';
  $('#round-gir').value = r.gir ?? '';
  $('#round-notes').value = r.notes;
  $('#round-form-heading').textContent = 'Edit round';
  $('#round-submit').textContent = 'Save changes';
  $('#round-cancel').classList.remove('hidden');
  $('.round-form-card').classList.add('editing');
  setFormError($('#round-form'), '');
  $('.round-form-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#round-score').focus({ preventScroll: true });
}

$('#round-cancel').addEventListener('click', resetRoundForm);

$('#round-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const id = $('#round-id').value;
  const removedSelected = $('#round-course').selectedOptions[0]?.dataset.removed === 'true';
  const body = {
    courseId: $('#round-course').value || null,
    playedOn: $('#round-date').value,
    score: $('#round-score').value,
    putts: $('#round-putts').value,
    fairwaysHit: $('#round-fir').value,
    gir: $('#round-gir').value,
    notes: $('#round-notes').value
  };

  // Quick client-side checks for instant feedback. The server validates everything again.
  setFormError(form, '');
  if (!body.courseId && !removedSelected) return setFormError(form, 'Pick a course.');
  if (!body.playedOn) return setFormError(form, 'Pick the date you played.');
  if (!body.score) return setFormError(form, 'Enter your total score.');
  if (body.putts && Number(body.putts) > Number(body.score)) return setFormError(form, "Putts can't be higher than your score.");

  try {
    await withBusy($('#round-submit'), 'Saving…', () =>
      id ? api(`/api/rounds/${id}`, { method: 'PUT', body }) : api('/api/rounds', { method: 'POST', body }));
    toast(id ? 'Round updated.' : 'Round saved. Nice playing!');
    resetRoundForm();
    refreshRounds();
  } catch (err) {
    setFormError(form, err.message);
  }
});

// Export. The link downloads directly; this just gives feedback.
$('#export-link').addEventListener('click', (e) => {
  if (state.rounds.size === 0 && filterParams().toString() === '') {
    e.preventDefault();
    toast('Log a round first. There is nothing to export yet.', true);
    return;
  }
  toast('Downloading your rounds as CSV…');
});

// ---------- Profile ----------

async function loadProfile() {
  try {
    const { user } = await api('/api/session');
    if (!user) return showAuth();
    state.user = user;
    $('#profile-username').textContent = user.username;
    $('#profile-role').textContent = user.role === 'admin' ? 'Administrator' : 'Golfer';
    $('#profile-since').textContent = formatDate(user.createdAt);
    $('#profile-rounds').textContent = user.roundCount;
    $('#profile-home').value = user.homeCourseId ? String(user.homeCourseId) : '';
    $('#profile-bio').value = user.bio;
    updateBioCount();
    setFormError($('#profile-form'), '');
  } catch (err) {
    toast(err.message, true);
  }
}

function updateBioCount() {
  $('#bio-count').textContent = `${$('#profile-bio').value.length} / 200`;
}
$('#profile-bio').addEventListener('input', updateBioCount);

$('#profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  setFormError(form, '');
  try {
    const user = await withBusy($('button[type="submit"]', form), 'Saving…', () =>
      api('/api/me', { method: 'PUT', body: { bio: $('#profile-bio').value, homeCourseId: $('#profile-home').value || null } }));
    state.user = user;
    toast('Profile saved.');
    resetRoundForm();
  } catch (err) {
    setFormError(form, err.message);
  }
});

// ---------- Admin ----------

async function loadAdmin() {
  await Promise.all([loadCourses().then(renderCourseRows), loadUsers()]);
}

function renderCourseRows() {
  const body = $('#course-rows');
  if (state.courses.length === 0) {
    body.innerHTML = '<tr><td colspan="5" class="muted">No courses yet. Add one with the form.</td></tr>';
    return;
  }
  body.innerHTML = state.courses.map((c) => `
    <tr>
      <td data-label="Course"><span><strong>${escapeHTML(c.name)}</strong>${c.city ? `<span class="sub">${escapeHTML(c.city)}</span>` : ''}</span></td>
      <td data-label="Par">${c.par}</td>
      <td data-label="Rating / Slope">${c.rating.toFixed(1)} / ${c.slope}</td>
      <td data-label="Rounds">${c.round_count ?? 0}</td>
      <td class="actions">
        <button type="button" class="btn btn-ghost btn-sm" data-action="edit-course" data-id="${c.id}" aria-label="Edit ${escapeHTML(c.name)}">Edit</button>
        <button type="button" class="btn btn-danger-ghost btn-sm" data-action="delete-course" data-id="${c.id}" aria-label="Delete ${escapeHTML(c.name)}">Delete</button>
      </td>
    </tr>`).join('');
}

function resetCourseForm() {
  $('#course-form').reset();
  $('#course-id').value = '';
  $('#course-form-heading').textContent = 'Add a course';
  $('#course-submit').textContent = 'Add course';
  $('#course-cancel').classList.add('hidden');
  setFormError($('#course-form'), '');
}
$('#course-cancel').addEventListener('click', resetCourseForm);

$('#course-rows').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const course = state.courses.find((c) => c.id === Number(btn.dataset.id));
  if (!course) return;

  if (btn.dataset.action === 'edit-course') {
    $('#course-id').value = course.id;
    $('#course-name').value = course.name;
    $('#course-city').value = course.city;
    $('#course-par').value = course.par;
    $('#course-rating').value = course.rating;
    $('#course-slope').value = course.slope;
    $('#course-form-heading').textContent = 'Edit course';
    $('#course-submit').textContent = 'Save changes';
    $('#course-cancel').classList.remove('hidden');
    $('#course-name').focus();
  }

  if (btn.dataset.action === 'delete-course') {
    const n = course.round_count || 0;
    const extra = n ? ` ${n} logged round${n === 1 ? '' : 's'} will keep their scores and course info.` : '';
    if (!(await confirmDialog(`Delete ${course.name}?${extra}`))) return;
    try {
      await api(`/api/courses/${course.id}`, { method: 'DELETE' });
      if ($('#course-id').value === String(course.id)) resetCourseForm();
      toast('Course deleted.');
      await loadCourses();
      renderCourseRows();
    } catch (err) {
      toast(err.message, true);
    }
  }
});

$('#course-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const id = $('#course-id').value;
  const body = {
    name: $('#course-name').value,
    city: $('#course-city').value,
    par: $('#course-par').value,
    rating: $('#course-rating').value,
    slope: $('#course-slope').value
  };
  setFormError(form, '');
  if (!body.name.trim() || !body.par || !body.rating || !body.slope) {
    return setFormError(form, 'Name, par, rating and slope are all required.');
  }
  try {
    await withBusy($('#course-submit'), 'Saving…', () =>
      id ? api(`/api/courses/${id}`, { method: 'PUT', body }) : api('/api/courses', { method: 'POST', body }));
    toast(id ? 'Course updated.' : 'Course added.');
    resetCourseForm();
    await loadCourses();
    renderCourseRows();
  } catch (err) {
    setFormError(form, err.message);
  }
});

async function loadUsers() {
  try {
    const users = await api('/api/admin/users');
    $('#user-rows').innerHTML = users.map((u) => {
      const isSelf = u.id === state.user.id;
      const next = u.role === 'admin' ? 'user' : 'admin';
      const action = isSelf
        ? '<span class="muted">You</span>'
        : `<button type="button" class="btn btn-ghost btn-sm" data-id="${u.id}" data-role="${next}" data-name="${escapeHTML(u.username)}">
             Make ${next === 'admin' ? 'admin' : 'golfer'}</button>`;
      return `
        <tr>
          <td data-label="Username"><strong>${escapeHTML(u.username)}</strong></td>
          <td data-label="Role"><span class="role-pill ${u.role === 'admin' ? 'admin' : ''}">${u.role === 'admin' ? 'Admin' : 'Golfer'}</span></td>
          <td data-label="Rounds">${u.roundCount}</td>
          <td data-label="Joined">${formatDate(u.createdAt)}</td>
          <td class="actions">${action}</td>
        </tr>`;
    }).join('');
  } catch (err) {
    toast(err.message, true);
  }
}

$('#user-rows').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-role]');
  if (!btn) return;
  const { id, role, name } = btn.dataset;
  if (role === 'admin' && !(await confirmDialog(`Give ${name} admin access? They'll be able to manage courses and users.`, 'Make admin'))) return;
  try {
    await withBusy(btn, 'Saving…', () => api(`/api/admin/users/${id}/role`, { method: 'PUT', body: { role } }));
    toast(`${name} is now ${role === 'admin' ? 'an admin' : 'a golfer'}.`);
    loadUsers();
  } catch (err) {
    toast(err.message, true);
  }
});

boot();
