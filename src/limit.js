// Caps API requests per visitor, because every visitor shares one Warcraft Logs allowance.
const WINDOW_MS = 60 * 60 * 1000;

export function createLimiter(max, now = Date.now) {
  let visitors = new Map();
  let started = now();
  return function allow(visitor) {
    if (now() - started >= WINDOW_MS) {
      visitors = new Map();
      started = now();
    }
    const used = (visitors.get(visitor) ?? 0) + 1;
    visitors.set(visitor, used);
    return used <= max;
  };
}
