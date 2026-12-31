// Minimal Warcraft Logs v2 GraphQL client: token handling, readable errors, short-lived cache.

export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const MINUTE = 60 * 1000;
const CACHE_MS = 10 * MINUTE;
// Every answer kept is points saved. Finished fights and the class list hardly change, and leaderboards move slowly.
const KEEP = { Classes: 24 * 60 * MINUTE, Fight: 24 * 60 * MINUTE, Performance: 24 * 60 * MINUTE, Top: 6 * 60 * MINUTE };
const CACHE_CHARS = 40_000_000; // Of JSON text. The free server has 512 MB, and parsed answers take several times their text.
const MAX_RETRIES = 3;
const AT_ONCE = 2; // Warcraft Logs refuses bursts, even from keys with points to spare.

const limitReached = () => new AppError(429, 'RATE_LIMITED',
  'This site has used up its hourly Warcraft Logs allowance. Try again within the hour.');

export function createWclClient(config, fetchImpl = fetch, maxChars = CACHE_CHARS) {
  let token = null;
  let pendingToken = null;
  const cache = new Map();
  let stored = 0;

  let active = 0;
  const waiting = [];
  let blockedUntil = 0;

  async function queued(work) {
    if (active >= AT_ONCE) await new Promise((resolve) => { waiting.push(resolve); });
    else active++;
    try {
      return await work();
    } finally {
      // Hand the place straight to the next in line, so nobody can slip in between.
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  }

  const refused = () => {
    const minutes = Math.ceil((blockedUntil - Date.now()) / MINUTE);
    return new AppError(429, 'RATE_LIMITED', `Warcraft Logs is limiting requests right now. ${minutes > 0
      ? `Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` : 'Try again in a few minutes.'}`);
  };

  async function send(url, options) {
    try {
      return await fetchImpl(url, { ...options, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new AppError(502, 'WCL_UNREACHABLE', 'Could not reach Warcraft Logs. Try again in a moment.');
    }
  }

  async function requestToken() {
    if (config.requestToken) { // In the browser, our server hands out the token.
      token = await config.requestToken();
      return token.value;
    }
    if (!config.clientId || !config.clientSecret) {
      throw new AppError(503, 'NOT_CONFIGURED',
        'This server has no Warcraft Logs API key yet. Set WCL_CLIENT_ID and WCL_CLIENT_SECRET in .env (see the README), or run "npm run demo" to look around with sample data.');
    }
    const res = await send(config.tokenUrl, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    if (res.status === 400 || res.status === 401) {
      throw new AppError(502, 'BAD_KEY', 'Warcraft Logs rejected the API key. Check WCL_CLIENT_ID and WCL_CLIENT_SECRET.');
    }
    if (!res.ok) throw new AppError(502, 'WCL_ERROR', `Warcraft Logs sign-in failed (HTTP ${res.status}).`);
    const body = await res.json();
    token = { value: body.access_token, expires: Date.now() + (body.expires_in - 60) * 1000 };
    return token.value;
  }

  function getToken() {
    if (token && token.expires > Date.now()) return token.value;
    pendingToken ??= requestToken().finally(() => { pendingToken = null; });
    return pendingToken;
  }

  async function run(query, variables, tries = 0) {
    // Asking again while blocked can make the block last longer.
    if (blockedUntil > Date.now()) throw refused();
    const bearer = await getToken();
    const res = await send(`${config.baseUrl}/api/v2/client`, {
      method: 'POST',
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    if (res.status === 401) {
      const text = await res.text();
      if (/opt/i.test(text)) {
        throw new AppError(503, 'OPT_IN_REQUIRED',
          `The API key must be opted in to Warcraft Logs' new rate limits before it can read Forever logs. Do that at ${config.baseUrl}/profile.`);
      }
      token = null;
      if (!tries) return run(query, variables, 1);
      throw new AppError(502, 'BAD_KEY', 'Warcraft Logs rejected the API key.');
    }
    // Can be a short burst limit as well as the hourly one, so wait briefly and try again before giving up.
    if (res.status === 429) {
      const asked = Number.parseFloat(res.headers.get('retry-after') ?? '');
      const wait = Number.isFinite(asked) ? asked : 2 ** (tries + 1);
      if (tries < MAX_RETRIES && wait <= 10) {
        await new Promise((resolve) => { setTimeout(resolve, wait * 1000); });
        return run(query, variables, tries + 1);
      }
      // The headers and text tell an hourly limit from one on the server's address.
      const headers = [...res.headers].filter(([k]) => /^(retry-after|server|cf-.*|.*ratelimit.*)$/.test(k)).map(([k, v]) => `${k}: ${v}`);
      console.warn(`Warcraft Logs refused a request (429). ${headers.join('; ')} | ${(await res.text()).replace(/\s+/g, ' ').slice(0, 300)}`);
      if (asked > 0) blockedUntil = Date.now() + asked * 1000;
      throw refused();
    }
    // The API answers 404 to callers it does not accept, including keys created or opted in minutes ago.
    if (res.status === 404) {
      throw new AppError(503, 'API_REFUSED',
        `Warcraft Logs did not accept this API key for Forever logs. Check that it is opted in at ${config.baseUrl}/profile. A new key can take a few minutes to start working.`);
    }
    if (!res.ok) throw new AppError(502, 'WCL_ERROR', `Warcraft Logs returned an error (HTTP ${res.status}).`);
    const text = await res.text();
    const body = JSON.parse(text);
    // Rankings have their own allowance. Past it the API still answers 200, with nulls that look like "no kills".
    if (body.errors?.some((e) => /no database points/i.test(e.message))) throw limitReached();
    // Lookups that miss come back as an error next to usable data, so only fail when nothing was returned.
    const hasData = body.data && Object.values(body.data).some((v) => v != null);
    if (body.errors?.length && !hasData) {
      throw new AppError(502, 'WCL_ERROR', `Warcraft Logs: ${body.errors[0].message}`);
    }
    return { data: body.data, partial: Boolean(body.errors?.length), size: text.length };
  }

  function drop(key) {
    stored -= cache.get(key)?.size ?? 0;
    cache.delete(key);
  }

  function gql(query, variables = {}) {
    const key = JSON.stringify([query, variables]);
    const hit = cache.get(key);
    drop(key);
    if (hit && hit.expires > Date.now()) {
      // Put back at the end, so the answers nobody asks for are the first to go.
      cache.set(key, hit);
      stored += hit.size;
      return hit.promise;
    }
    const entry = { size: 0, expires: Date.now() + (KEEP[/^query (\w+)/.exec(query)?.[1]] ?? CACHE_MS) };
    const current = () => cache.get(key) === entry;
    entry.promise = queued(() => run(query, variables)).then(({ data, partial, size }) => {
      if (!current()) return data;
      if (partial) {
        drop(key);
        return data;
      }
      entry.size = size;
      stored += size;
      for (const oldest of cache.keys()) {
        if (stored <= maxChars) break;
        drop(oldest);
      }
      return data;
    });
    cache.set(key, entry);
    entry.promise.catch(() => { if (current()) drop(key); });
    return entry.promise;
  }
  // For visitors' browsers. It can only read public logs, and does not reveal the secret.
  gql.token = async () => {
    await getToken();
    return token;
  };
  return gql;
}
