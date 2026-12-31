// Item stats from Wowhead's public tooltips, which include Forever's new raid items. Warcraft Logs has none.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // Hotfixes change items now and then.
const PARALLEL = 6;
const FORMAT = 2; // Raise when parseTooltip changes, so saved results are read again.

const STATS = [
  ['strength', /^\+(\d+) Strength/], ['agility', /^\+(\d+) Agility/], ['stamina', /^\+(\d+) Stamina/],
  ['intellect', /^\+(\d+) Intellect/], ['spirit', /^\+(\d+) Spirit/],
  ['armor', /^\+?(\d+) Armor$/], ['weaponDps', /^\(([\d.]+) damage per second\)/],
  ['attackPower', /^(?:Equip: )?\+(\d+) Attack Power(?! against| in )/], ['rangedAttackPower', /^(?:Equip: )?\+(\d+) Ranged Attack Power/],
  ['hit', /^Equip: Improves your chance to hit by ([\d.]+)%/],
  ['crit', /^Equip: Improves your chance to get a critical strike by ([\d.]+)%/i],
  ['meleeCrit', /^Equip: Improves your chance to get a critical strike with melee and ranged attacks by ([\d.]+)%/i],
  ['spellCrit', /^Equip: Improves your chance to get a critical strike with spells by ([\d.]+)%/i],
  ['spellHit', /^Equip: Improves your chance to hit with spells by ([\d.]+)%/i],
  ['haste', /^Equip: (?:Increases|Improves) your (?:attack speed|haste)(?: by)? ([\d.]+)%/i],
  ['mp5', /^(?:Equip: )?Restores \+?(\d+) mana (?:per|every) 5 sec/i],
  ['defense', /^Equip: Increased Defense \+(\d+)/],
  ['expertise', /^Equip: Reduces chance to be Dodged or Parried by ([\d.]+)%/i],
];
const SPELL_POWER = /^Equip: Increases (?:damage and healing done by magical spells and effects|spell damage and healing) by up to (\d+)/i;
const HEALING = /^Equip: Increases healing done by up to (\d+) and damage done by up to (\d+)/i;
const SCHOOL = /^Equip: Increases damage done by (Shadow|Fire|Frost|Nature|Arcane|Holy) spells and effects by up to (\d+)/i;
const EFFECT = /^(Use|Chance on hit|Equip): /;

export function parseTooltip(html) {
  // Set bonuses follow the item's own lines and do not belong to this item alone.
  const lines = html.split('item-set=')[0]
    .replace(/<br ?\/?>|<\/(?:div|td|th|tr)>/g, '\n').replace(/<!--.*?-->|<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#0?39;/g, "'").split('\n').map((l) => l.trim()).filter(Boolean);
  const stats = {};
  let effect = false;
  const add = (key, value) => { stats[key] = (stats[key] ?? 0) + Number(value); };
  for (const line of lines) {
    let m;
    if ((m = SPELL_POWER.exec(line))) { add('spellDamage', m[1]); add('healing', m[1]); continue; }
    if ((m = HEALING.exec(line))) { add('healing', m[1]); add('spellDamage', m[2]); continue; }
    if ((m = SCHOOL.exec(line))) { add(`${m[1].toLowerCase()}Damage`, m[2]); continue; }
    const known = STATS.find(([, pattern]) => pattern.test(line));
    if (known) add(known[0], known[1].exec(line)[1]);
    else if (EFFECT.test(line)) effect = true;
  }
  return { stats, effect };
}

const ENCHANT_STATS = {
  strength: ['strength'], agility: ['agility'], stamina: ['stamina'], intellect: ['intellect'], spirit: ['spirit'],
  'all stats': ['strength', 'agility', 'stamina', 'intellect', 'spirit'], armor: ['armor'], defense: ['defense'],
  'attack power': ['attackPower'], 'ranged attack power': ['rangedAttackPower'], 'spell power': ['spellDamage', 'healing'],
  'spell damage': ['spellDamage'], healing: ['healing'], haste: ['haste'], 'attack speed': ['haste'], hit: ['hit'], crit: ['crit'],
  ...Object.fromEntries(['fire', 'frost', 'shadow', 'nature', 'arcane', 'holy'].map((s) => [`${s} damage`, [`${s}Damage`]])),
};

// Reads names such as "Agility +8", "+16 Spell Power" and "Attack Power +10 and Armor +40".
export function parseEnchant(name) {
  const stats = {};
  for (const part of (name ?? '').replace(/healing and spell damage/i, 'Spell Power').split(' and ')) {
    const m = /^\+(?<n>[\d.]+)%? (?<stat>.+)$/.exec(part) ?? /^(?<stat>.+?) \+(?<n>[\d.]+)%?$/.exec(part);
    for (const key of ENCHANT_STATS[m?.groups.stat.toLowerCase()] ?? []) stats[key] = (stats[key] ?? 0) + Number(m.groups.n);
  }
  return stats;
}

export function createItemSource(config, fetchImpl = fetch) {
  const memory = new Map();

  async function load(id) {
    const file = `${config.cacheDir}/item-${id}.json`;
    try {
      const saved = JSON.parse(await readFile(file, 'utf8'));
      if (saved.format === FORMAT && Date.now() - saved.time < MAX_AGE_MS) return saved.item;
    } catch { /* Not saved yet, or unreadable: fetch it again. */ }
    const res = await fetchImpl(`${config.itemUrl}/${id}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const item = parseTooltip((await res.json()).tooltip);
    try {
      await mkdir(config.cacheDir, { recursive: true });
      await writeFile(file, JSON.stringify({ format: FORMAT, time: Date.now(), item }));
    } catch { /* A read-only disk only costs a repeat download. */ }
    return item;
  }

  // Resolves to a Map of id to stats. Items that cannot be read are left out.
  return async function getItems(ids) {
    const queue = [...new Set(ids)].filter(Number.isInteger);
    const found = new Map();
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        if (!memory.has(id)) memory.set(id, load(id));
        try {
          found.set(id, await memory.get(id));
        } catch {
          memory.delete(id);
        }
      }
    }));
    return found;
  };
}
