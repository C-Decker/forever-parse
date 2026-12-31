// Runs the lookups in the visitor's browser, with a read-only token from our server.
// Warcraft Logs limits each internet address, and a free server shares its address with strangers.
import { AppError, createWclClient } from '/lib/wcl.js';
import { createService } from '/lib/service.js';
import { createItemSource } from '/lib/items.js';

async function requestToken() {
  let res;
  try {
    res = await fetch('/api/token');
  } catch {
    throw new AppError(502, 'OFFLINE', 'Could not reach the server. Check your connection and try again.');
  }
  const body = await res.json();
  if (!res.ok) throw new AppError(res.status, body.error.code, body.error.message);
  return body;
}

const itemStore = {
  read: async (id) => JSON.parse(localStorage.getItem(`item-${id}`)),
  write: async (id, saved) => localStorage.setItem(`item-${id}`, JSON.stringify(saved)),
};

export function createDirectApi(config) {
  const browserFetch = (...args) => fetch(...args);
  const gql = createWclClient({ ...config, requestToken }, browserFetch);
  const service = createService(gql, config, createItemSource(config, browserFetch, itemStore));
  const log = (p, side) => ({ code: p[`${side}Code`], fightId: Number(p[`${side}Fight`]), name: p[`${side}Name`] });
  const routes = {
    character: (p) => service.getCharacter({ ...p, name: p.name.trim().replace(/\s+/g, ' ') }),
    encounter: (p) => service.getEncounter({ characterId: p.character, encounterId: p.encounter, metric: p.metric, code: p.code, fightId: p.fight }),
    compare: (p) => service.compare({ you: log(p, 'you'), top: log(p, 'top'), metric: p.metric }),
  };
  return async (path, params) => {
    try {
      // The same plain data the server would send.
      return JSON.parse(JSON.stringify(await routes[path](params)));
    } catch (err) {
      if (err instanceof AppError) throw err;
      console.error(err);
      throw new Error('Something went wrong while reading the logs.');
    }
  };
}
