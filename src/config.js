import { fileURLToPath } from 'node:url';

try {
  process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
}

const base = (process.env.WCL_BASE_URL || 'https://forever.warcraftlogs.com').replace(/\/+$/, '');

export const config = {
  port: Number(process.env.PORT) || 3000,
  baseUrl: base,
  tokenUrl: process.env.WCL_TOKEN_URL || `${base}/oauth/token`,
  // Behind a host's proxy, the header holding the visitor's address. Unset, the connection's own address is used.
  clientIpHeader: (process.env.CLIENT_IP_HEADER || '').toLowerCase(),
  requestsPerHour: Number(process.env.REQUESTS_PER_HOUR) || 150,
  // A "Public Client" ID. With it, visitors sign in and their own browsers do the lookups.
  publicClientId: process.env.WCL_PUBLIC_CLIENT_ID || '',
  clientId: process.env.WCL_CLIENT_ID || '',
  clientSecret: process.env.WCL_CLIENT_SECRET || '',
  itemUrl: 'https://nether.wowhead.com/forever/tooltip/item',
  cacheDir: fileURLToPath(new URL('../.cache', import.meta.url)),
  // Forever has no realms: Warcraft Logs uses the ruleset where a realm slug would go.
  rulesets: (process.env.WCL_RULESETS || 'normal,pvp,roleplay,roleplay-pvp').split(',').map((s) => s.trim()).filter(Boolean),
  regions: ['us', 'eu', 'kr', 'tw', 'cn'],
  zones: [
    { id: 3002, name: 'Hyjal Summit' },
    { id: 3003, name: 'The Barrow Deeps' },
    { id: 3001, name: "Onyxia's Lair" },
  ],
};
