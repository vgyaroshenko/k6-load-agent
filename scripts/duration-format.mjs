/**
 * Formats k6-style duration strings ("5m", "1h", "90s") as human-readable
 * Ukrainian phrases with correct pluralization, e.g. "5 хвилин", "1 годину".
 */

function pluralUk(n, [one, few, many]) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) return few;
  return many;
}

export function formatDurationUk(dur) {
  const m = String(dur || '').match(/^(\d+)(s|m|h)$/);
  if (!m) return dur ? String(dur) : 'н/д';
  const n = parseInt(m[1], 10);
  const unit = m[2];
  if (unit === 's') return `${n} ${pluralUk(n, ['секунду', 'секунди', 'секунд'])}`;
  if (unit === 'm') return `${n} ${pluralUk(n, ['хвилину', 'хвилини', 'хвилин'])}`;
  return `${n} ${pluralUk(n, ['годину', 'години', 'годин'])}`;
}
