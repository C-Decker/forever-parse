// Runs the lookups in the visitor's own browser, signed in to their own Warcraft Logs account.
// Warcraft Logs limits each internet address, and a free server shares its address with strangers.
import { AppError, createWclClient } from '/lib/wcl.js';
import { createService } from '/lib/service.js';
import { createItemSource } from '/lib/items.js';

const TOKEN = 'wcl-token';
const PENDING = 'wcl-pending';
const redirectUri = `${location.origin}/login`;

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

function savedToken() {
  try {
    const token = JSON.parse(localStorage.getItem(TOKEN));
    return token?.expires > Date.now() ? token.value : null;
  } catch {
    return null;
  }
}

export const isSignedIn = () => savedToken() !== null;
export const signOut = () => localStorage.removeItem(TOKEN);

// Leaves for Warcraft Logs, and comes back to finish the search in `address`.
export async function signIn({ baseUrl, publicClientId }, address) {
  const pending = { state: random(), verifier: random(), address };
  sessionStorage.setItem(PENDING, JSON.stringify(pending));
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pending.verifier));
  location.assign(`${baseUrl}/oauth/authorize?${new URLSearchParams({
    client_id: publicClientId, redirect_uri: redirectUri, response_type: 'code', state: pending.state,
    code_challenge: base64url(new Uint8Array(hash)), code_challenge_method: 'S256',
  })}`);
}

// Handles the return from Warcraft Logs. Only an answer to a sign-in started in this tab is accepted.
export async function finishSignIn({ baseUrl, publicClientId }) {
  if (location.pathname !== '/login') return;
  const answer = new URLSearchParams(location.search);
  const pending = JSON.parse(sessionStorage.getItem(PENDING) ?? 'null');
  sessionStorage.removeItem(PENDING);
  history.replaceState(null, '', pending?.address ? `/${pending.address}` : '/');
  if (answer.get('error') === 'access_denied') throw new Error('You cancelled the sign-in. Press Search to try again.');
  if (!pending || !answer.get('code') || answer.get('state') !== pending.state) throw new Error('The sign-in did not finish. Press Search to try again.');
  let body;
  try {
    const res = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code', client_id: publicClientId, redirect_uri: redirectUri,
        code: answer.get('code'), code_verifier: pending.verifier,
      }),
    });
    body = res.ok ? await res.json() : null;
  } catch { /* Explained below. */ }
  if (!body?.access_token) throw new Error('Warcraft Logs did not complete the sign-in. Press Search to try again.');
  localStorage.setItem(TOKEN, JSON.stringify({ value: body.access_token, expires: Date.now() + (body.expires_in - 60) * 1000 }));
}

const itemStore = {
  read: async (id) => JSON.parse(localStorage.getItem(`item-${id}`)),
  write: async (id, saved) => localStorage.setItem(`item-${id}`, JSON.stringify(saved)),
};

export function createDirectApi(config) {
  const getBrowser = (...args) => fetch(...args);
  const gql = createWclClient({ ...config, userToken: savedToken }, getBrowser);
  const service = createService(gql, config, createItemSource(config, getBrowser, itemStore));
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
      if (err.code === 'SIGN_IN') signOut();
      if (err instanceof AppError) throw err;
      console.error(err);
      throw new Error('Something went wrong while reading the logs.');
    }
  };
}
