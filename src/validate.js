// Small validation helpers. Each one returns a clean value or throws an HttpError(400)
// with a message that is safe to show to the user.

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const isBlank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

function text(value, label, { min = 0, max = 255, required = false } = {}) {
  if (isBlank(value)) {
    if (required) throw new HttpError(400, `${label} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new HttpError(400, `${label} must be text.`);
  const v = value.trim();
  if (v.length < min || v.length > max) {
    throw new HttpError(400, `${label} must be ${min}–${max} characters.`);
  }
  return v;
}

function int(value, label, { min, max, required = false } = {}) {
  if (isBlank(value)) {
    if (required) throw new HttpError(400, `${label} is required.`);
    return null;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new HttpError(400, `${label} must be a whole number from ${min} to ${max}.`);
  }
  return n;
}

function decimal(value, label, { min, max }) {
  const n = Number(value);
  if (isBlank(value) || !Number.isFinite(n) || n < min || n > max) {
    throw new HttpError(400, `${label} must be a number from ${min} to ${max}.`);
  }
  return Math.round(n * 10) / 10;
}

// Dates are plain YYYY-MM-DD strings. One day of slack on "future" covers time zone differences.
function date(value, label, { required = false, noFuture = false } = {}) {
  if (isBlank(value)) {
    if (required) throw new HttpError(400, `${label} is required.`);
    return null;
  }
  const ok = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const parsed = ok ? new Date(`${value}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, `${label} must be a valid date.`);
  }
  if (value < '1900-01-01') throw new HttpError(400, `${label} is too far in the past.`);
  if (noFuture) {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    if (value > tomorrow) throw new HttpError(400, `${label} can't be in the future.`);
  }
  return value;
}

// Route ids must be positive integers. Anything else is treated as "not found".
function id(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

module.exports = { HttpError, text, int, decimal, date, id };
