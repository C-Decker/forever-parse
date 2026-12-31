import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { AppError, createWclClient } from './wcl.js';
import { createLimiter } from './limit.js';
import { createItemSource } from './items.js';
import { itemFiles } from './item-files.js';
import { createTalentSource } from './talents.js';
import { createService } from './service.js';

const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/dom.js': ['dom.js', 'text/javascript; charset=utf-8'],
  '/timeline.js': ['timeline.js', 'text/javascript; charset=utf-8'],
  '/direct.js': ['direct.js', 'text/javascript; charset=utf-8'],
  // Visitors' browsers run these to look up logs themselves.
  ...Object.fromEntries(['wcl', 'service', 'consumables', 'weights', 'analyze', 'gear', 'items', 'boss', 'debuffs', 'raid-buffs']
    .map((name) => [`/lib/${name}.js`, [`../src/${name}.js`, 'text/javascript; charset=utf-8']])),
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': `default-src 'self'; connect-src 'self' ${config.baseUrl} ${new URL(config.itemUrl).origin}; img-src 'self' data: https://wow.zamimg.com; frame-ancestors 'none'; base-uri 'none'`,
};

const bad = (message) => new AppError(400, 'BAD_REQUEST', message);

function readers(params) {
  const text = (key, max = 60) => {
    const value = (params.get(key) ?? '').trim().replace(/\s+/g, ' ');
    if (!value || value.length > max) throw bad(`Missing or invalid "${key}".`);
    return value;
  };
  const int = (key) => {
    const value = Number(params.get(key));
    if (!Number.isInteger(value) || value <= 0) throw bad(`Missing or invalid "${key}".`);
    return value;
  };
  const oneOf = (key, allowed, optional) => {
    const value = (params.get(key) ?? '').toLowerCase();
    if (!value && optional) return undefined;
    if (!allowed.includes(value)) throw bad(`Missing or invalid "${key}".`);
    return value;
  };
  const log = (prefix) => {
    const code = text(`${prefix}Code`);
    if (!/^(a:)?[A-Za-z0-9]+$/.test(code)) throw bad('Invalid report code.');
    return { code, fightId: int(`${prefix}Fight`), name: text(`${prefix}Name`) };
  };
  return { text, int, oneOf, log };
}

export function createApp(service, { demo = false, clientIpHeader = '', requestsPerHour = Infinity, getToken = null, getTalents = async () => ({}) } = {}) {
  const allow = createLimiter(requestsPerHour);
  // If the proxy header is configured but missing, there is no way to tell visitors apart, so nobody is limited.
  const visitor = (req) => (clientIpHeader ? req.headers[clientIpHeader] : req.socket.remoteAddress);

  const routes = {
    '/api/config': async () => ({
      demo, regions: config.regions, rulesets: config.rulesets,
      ...(getToken ? { direct: { baseUrl: config.baseUrl, itemUrl: config.itemUrl, zones: config.zones, rulesets: config.rulesets } } : {}),
    }),
    '/api/talents': getTalents,
    ...(getToken ? { '/api/token': getToken } : {}),
    '/api/character': (r) => service.getCharacter({
      name: r.text('name'), region: r.oneOf('region', config.regions),
      ruleset: r.oneOf('ruleset', config.rulesets, true), metric: r.oneOf('metric', ['dps', 'hps'], true),
    }),
    '/api/encounter': (r, params) => service.getEncounter({
      characterId: r.int('character'), encounterId: r.int('encounter'), metric: r.oneOf('metric', ['dps', 'hps']),
      ...(params.has('code') ? { code: r.text('code'), fightId: r.int('fight') } : {}),
    }),
    '/api/compare': (r) => service.compare({ you: r.log('you'), top: r.log('top'), metric: r.oneOf('metric', ['dps', 'hps']) }),
  };

  return createServer(async (req, res) => {
    const reply = (status, type, body) => {
      res.writeHead(status, { ...HEADERS, 'content-type': type, 'cache-control': 'no-cache' });
      res.end(body);
    };
    const json = (status, body) => reply(status, 'application/json; charset=utf-8', JSON.stringify(body));
    try {
      if (req.method !== 'GET') return json(405, { error: { code: 'METHOD', message: 'Only GET is supported.' } });
      const url = new URL(req.url, 'http://localhost');
      if (Object.hasOwn(FILES, url.pathname)) {
        const [file, type] = FILES[url.pathname];
        return reply(200, type, await readFile(new URL(`../public/${file}`, import.meta.url)));
      }
      if (Object.hasOwn(routes, url.pathname)) {
        const who = visitor(req);
        if (!['/api/config', '/api/talents'].includes(url.pathname) && who && !allow(who)) {
          throw new AppError(429, 'TOO_MANY_REQUESTS', 'You have made a lot of lookups. Try again in an hour, so there is room for everyone.');
        }
        return json(200, await routes[url.pathname](readers(url.searchParams), url.searchParams));
      }
      return json(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
    } catch (err) {
      if (err instanceof AppError) return json(err.status, { error: { code: err.code, message: err.message } });
      console.error(err);
      return json(500, { error: { code: 'INTERNAL', message: 'Something went wrong on the server.' } });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const demo = process.argv.includes('--demo');
  const sample = demo && await import('./demo.js');
  const gql = demo ? sample.demoGql : createWclClient(config);
  const items = demo ? sample.demoItems : createItemSource(config, fetch, itemFiles(config.cacheDir));
  createApp(createService(gql, config, items), { ...config, demo, getTalents: demo ? sample.demoTalents : createTalentSource(config), getToken: demo ? null : gql.token }).listen(config.port, () => {
    console.log(`WoW Forever Parse${demo ? ' (sample data)' : ''}: http://localhost:${config.port}`);
    if (!demo && !(config.clientId && config.clientSecret)) console.warn('No Warcraft Logs API key set. See the README.');
  });
}
