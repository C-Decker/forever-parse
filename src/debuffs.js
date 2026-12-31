// Debuffs that help the whole raid, and how long they were on the boss.
//
// Checked against Forever's own spell texts. Shadow Weaving, Winter's Chill, Fire Vulnerability,
// Shadow Vulnerability, Stormstrike and Hemorrhage only help the player who cast them, so they are not here.
const GROUPS = [
  { id: 'damage', label: 'Boss takes more damage', debuffs: {
    'Curse of the Elements': '10% more magic damage taken',
    'Spell Vulnerability': '15% more spell damage taken',
    'Sunder Armor': 'Less armor, stacks 5 times',
    'Expose Armor': 'Less armor',
    'Faerie Fire': 'Less armor',
    'Curse of Recklessness': 'Less armor',
    'Armor Shatter': 'Less armor, stacks 3 times',
    "Hunter's Mark": 'More ranged attack power against it',
    'Gift of Arthas': '8 more damage from each physical hit',
    'Judgement of the Crusader': 'More holy damage taken',
  } },
  { id: 'restore', label: 'Mana and healing for the raid', debuffs: {
    'Judgement of Wisdom': 'Attacks can restore mana',
    'Judgement of Light': 'Melee attacks can heal',
    'Vampiric Embrace': "Heals the priest's group",
  } },
  { id: 'weaken', label: 'Boss hits less', debuffs: {
    'Demoralizing Shout': 'Less attack power',
    'Demoralizing Roar': 'Less attack power',
    Vindication: 'Less attack power',
    'Curse of Weakness': 'Less physical damage',
    'Thunder Clap': 'Attacks slower',
    'Insect Swarm': 'Misses more',
    'Scorpid Sting': 'Misses more',
    'Curse of Tongues': 'Casts slower',
  } },
];
const WANTED = new Set(GROUPS.flatMap((g) => Object.keys(g.debuffs)));
const plain = (name) => name.replace(/ \(.*\)$/, ''); // "Faerie Fire (Feral)" does the same as "Faerie Fire".

// Bosses only. Adds die at different speeds in every raid, which would blur the numbers.
export function bossIds(npcs, fight) {
  const present = fight.enemyNPCs && new Set(fight.enemyNPCs.map((e) => e.id));
  return npcs.filter((n) => n.subType === 'Boss' && (!present || present.has(n.id))).map((n) => n.id);
}

// Two druids or two ranks can overlap, so time covered twice counts once.
function covered(bands) {
  let end = -Infinity;
  let sum = 0;
  for (const b of [...bands].sort((a, c) => a.startTime - c.startTime)) {
    sum += Math.max(0, b.endTime - Math.max(end, b.startTime));
    end = Math.max(end, b.endTime);
  }
  return sum;
}

// `tables` has one debuff table for each boss. With several bosses, the one that had the debuff longest counts.
export function readDebuffs(tables, fight) {
  const duration = fight.endTime - fight.startTime;
  const best = new Map();
  for (const table of tables) {
    const found = new Map();
    for (const aura of table?.data?.auras ?? []) {
      const name = plain(aura.name ?? '');
      if (!WANTED.has(name)) continue;
      const row = found.get(name) ?? { icon: aura.abilityIcon ?? null, bands: [] };
      row.bands.push(...(aura.bands ?? []));
      found.set(name, row);
    }
    for (const [name, { icon, bands }] of found) {
      const uptime = Math.min(100, Math.round((100 * covered(bands)) / duration));
      if (uptime > (best.get(name)?.uptime ?? -1)) best.set(name, { name, icon, uptime });
    }
  }
  return [...best.values()];
}

// Debuffs either raid had, with the uptime in both.
export function compareDebuffs(you, top) {
  const find = (side, name) => side.debuffs.find((d) => d.name === name);
  return GROUPS.map(({ id, label, debuffs }) => ({
    id, label,
    rows: Object.entries(debuffs).filter(([name]) => find(you, name) || find(top, name)).map(([name, effect]) => ({
      name, effect, icon: (find(you, name) ?? find(top, name)).icon, you: find(you, name)?.uptime ?? 0, top: find(top, name)?.uptime ?? 0,
    })),
  })).filter((g) => g.rows.length);
}
