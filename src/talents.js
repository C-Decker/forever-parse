// Talent names from Wowhead's WoW Forever talent calculator. Warcraft Logs only has their ID numbers.
import { AppError } from './wcl.js';

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const START = 'WH.setPageData("wow.talentCalcClassic.classicplus.data",';

// The file is a script. This cuts out the one JSON object, and never runs any of it.
function cutObject(text) {
  const from = text.indexOf(START) + START.length;
  if (from < START.length) throw new Error('Talent data not found');
  let depth = 0;
  let quoted = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return JSON.parse(text.slice(from, i + 1));
  }
  throw new Error('Talent data is cut short');
}

// Left to right as in the game. Wowhead still uses a few old names, given here before the colon.
const TREES = {
  Druid: ['Balance', 'FeralCombat:Feral Combat', 'Restoration'],
  Hunter: ['BeastMastery:Beast Mastery', 'Marksmanship', 'Survival'],
  Mage: ['Arcane', 'Fire', 'Frost'],
  Paladin: ['Holy', 'Protection', 'Combat:Retribution'],
  Priest: ['Discipline', 'Holy', 'Shadow'],
  Rogue: ['Assassination', 'Combat', 'Subtlety'],
  Shaman: ['ElementalCombat:Elemental', 'Enhancement', 'Restoration'],
  Warlock: ['Curses:Affliction', 'Summoning:Demonology', 'Destruction'],
  Warrior: ['Arms', 'Fury', 'Protection'],
};

// "DruidFeralCombat" is the druid's second tree, Feral Combat.
function readTree(description) {
  const [, className, key] = /^([A-Z][a-z]+)(.*)$/.exec(description ?? '') ?? [];
  const order = (TREES[className] ?? []).findIndex((t) => t.split(':')[0] === key);
  return { className, tree: order < 0 ? key : TREES[className][order].split(':').at(-1), order: order < 0 ? 9 : order };
}

export function parseTalents(text) {
  const data = cutObject(text);
  const talents = {};
  for (const [treeId, nodes] of Object.entries(data.talents)) {
    const place = readTree(data.trees[treeId]?.description);
    for (const node of Object.values(nodes)) {
      const max = node.ranks.length;
      talents[node.id] = {
        name: node.name, ...place, row: node.row, col: node.col, max, icon: node.icon,
        text: node.descriptions?.[max] ?? '', needs: (node.requires ?? []).map((r) => r.id),
      };
    }
  }
  return talents;
}

export function createTalentSource(config, fetchImpl = fetch) {
  let saved = null;
  let pending = null;
  async function load() {
    const res = await fetchImpl(config.talentUrl, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    saved = { talents: parseTalents(await res.text()), time: Date.now() };
  }
  return async function getTalents() {
    if (!saved || Date.now() - saved.time > MAX_AGE_MS) {
      pending ??= load().finally(() => { pending = null; });
      try {
        await pending;
      } catch (err) {
        console.warn(`Could not read talent names from Wowhead: ${err.message}`);
        // Yesterday's names are better than none.
        if (!saved) throw new AppError(502, 'NO_TALENTS', 'Talent names could not be loaded from Wowhead. Try again in a few minutes.');
      }
    }
    return saved.talents;
  };
}
