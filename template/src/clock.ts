// Clock rule: the app reads "now" from the URL parameter `now` when it is present, so tests can pin the date.
// Use now() everywhere instead of new Date().
export function now(): Date {
  const value = new URLSearchParams(window.location.search).get("now");
  if (value) {
    // A bare date such as 2026-12-05 means local midnight, not UTC midnight.
    const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}
