// Invented data in the same shapes the Warcraft Logs API returns. Used by "npm run demo" and the tests.

const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 27, 20);
const BOSSES = {
  3001: [[251084, 'Onyxia']],
  3002: [[900001, 'Bandalar'], [900002, 'Old Gloomlurker'], [900003, 'Gharalis the Abyssal'], [900004, 'Kathris the Haunted']],
  3003: [[900101, 'Chillhowl'], [900102, 'Elder Tangleclaw'], [900103, 'Amethrax']],
};
const all = Object.values(BOSSES).flat();
const bossName = (id) => all.find((b) => b[0] === id)?.[1];

const kills = (encounter) => [
  { code: 'demoYou1', fightID: 4, percent: 61.4, amount: 512, duration: 192_000, at: START },
  { code: 'demoYou2', fightID: 9, percent: 38.2, amount: 431, duration: 221_000, at: START - 7 * DAY },
].map((k) => ({
  report: { code: `${k.code}x${encounter}`, fightID: k.fightID, startTime: k.at }, startTime: k.at, spec: 'Combat', class: 8,
  amount: k.amount, rankPercent: k.percent, duration: k.duration,
}));

function character(query) {
  const out = { id: 1, name: 'Sample Rogue', hidden: false, classID: 8, server: { name: 'Normal', slug: 'normal', region: { slug: 'us' } } };
  for (const [zone, bosses] of Object.entries(BOSSES)) {
    out[`z${zone}`] = {
      metric: query.includes('metric: hps') ? 'hps' : 'dps',
      rankings: bosses.map(([id, name], i) => (i === 3
        ? { encounter: { id, name }, totalKills: 0, rankPercent: null }
        : { encounter: { id, name }, totalKills: 2, rankPercent: 61.4 + i * 9, medianPercent: 49.8 + i * 6, bestAmount: 512, bestSpec: 'Combat' })),
    };
  }
  return out;
}

const aura = (ability, name) => ({ ability, name });
const SIDES = {
  you: {
    talents: [[1, 5], [2, 3], [3, 1], [4, 2]],
    name: 'Sample Rogue', duration: 192_000, every: 3100, pauses: [60_000, 120_000], ilvl: 60, enchanted: false, oil: 0,
    spells: [['Sinister Strike', 38_000, 0.62], ['Eviscerate', 17_500, 0.18], ['Slice and Dice', 0, 0.2]],
    windfury: 0.6,
    debuffs: [['Sunder Armor', 0.71], ['Faerie Fire', 0.9], ['Demoralizing Shout', 0.4], ['Corruption', 0.8]],
    melee: 42_800, sliceUptime: 0.66,
    auras: [aura(17538, 'Elixir of the Mongoose'), aura(24799, 'Well Fed'), aura(21850, 'Gift of the Wild'), aura(25289, 'Battle Shout')],
    potions: [[17531, 'Restore Mana', 70_000]], stats: { strength: 140, agility: 390, stamina: 300, intellect: 60, spirit: 80, armor: 2900, critSpell: 90 },
  },
  top: {
    talents: [[1, 5], [2, 5], [3, 1], [5, 1]],
    name: 'Paragon Example', duration: 171_000, every: 2250, pauses: [], ilvl: 64, enchanted: true, oil: 2506,
    spells: [['Sinister Strike', 47_000, 0.6], ['Eviscerate', 27_500, 0.2], ['Slice and Dice', 0, 0.14], ['Adrenaline Rush', 0, 0.02], ['Blade Flurry', 0, 0.04]],
    windfury: 1,
    debuffs: [['Curse of the Elements', 0.98], ['Sunder Armor', 0.97], ['Faerie Fire', 0.92], ['Demoralizing Shout', 0.7]],
    melee: 59_000, sliceUptime: 0.94,
    auras: [aura(17628, 'Supreme Power'), aura(17538, 'Elixir of the Mongoose'), aura(16323, 'Juju Power'), aura(24799, 'Well Fed'),
      aura(21850, 'Gift of the Wild'), aura(25289, 'Battle Shout'), aura(25291, 'Greater Blessing of Might')],
    stats: { strength: 171, agility: 442, stamina: 318, intellect: 60, spirit: 84, armor: 3050, critSpell: 126 },
    external: [{ at: 21_000, guid: 10060, name: 'Power Infusion' }],
    potions: [[9512, 'Restore Energy', -4000], [13241, 'Goblin Sapper Charge', 60_000]],
  },
};

// The slower kill sees everything a little later.
function bossCasts(start, s) {
  const adds = [70, 73, 77, 80].map((t) => ({ type: 'cast', timestamp: start + t * 1000, sourceID: 21, ability: { guid: 9100, name: 'Sample Bite' } }));
  const plan = [['Sample Slam', 14, 2, 24], ['Sample Roots', 38, 3, 60], ['Sample Storm', 52, 0, 45]];
  return plan.flatMap(([name, first, cast, every]) => {
    const out = [];
    for (let t = first * (s.duration / 180_000); t < s.duration / 1000 - 4; t += every) {
      const add = (type, at) => out.push({ type, timestamp: start + Math.round(at * 1000), sourceID: 20, ability: { guid: 9000 + first, name } });
      if (cast) add('begincast', t);
      add('cast', t + cast);
    }
    return out;
  }).concat(adds).sort((a, b) => a.timestamp - b.timestamp);
}

function report(code, vars) {
  const s = code.startsWith('demoYou') ? SIDES.you : SIDES.top;
  const encounterID = Number(code.split('x').at(-1));
  const fightID = vars.fights[0];
  const start = 500_000;
  const end = start + s.duration;

  const events = [];
  let i = 0;
  const wheel = s.spells.flatMap(([name, , part]) => Array(Math.round(part * 50)).fill(name));
  for (let t = 400; t < s.duration; t += s.every) {
    if (s.pauses.some((p) => t > p && t < p + 9000)) continue;
    const name = wheel[(i++ * 17) % wheel.length];
    events.push({ type: 'cast', timestamp: start + t, ability: { guid: 1000 + name.length, name } });
  }
  for (const [guid, name, at] of s.potions) events.push({ type: 'cast', timestamp: start + at, ability: { guid, name } });

  const gear = [0, 1, 2, 4, 5, 6, 7, 8, 9, 14, 15, 16].map((slot) => ({
    id: (s.enchanted && slot % 3 === 0 ? 300 : 100) + slot, slot, name: `${s.enchanted && slot % 3 === 0 ? 'Better sample' : 'Sample'} item ${slot}`,
    itemLevel: s.enchanted && slot % 3 === 0 ? s.ilvl + slot : 60,
    permanentEnchant: s.enchanted || ![8, 14].includes(slot) ? 1 : undefined,
    temporaryEnchant: slot >= 15 && s.oil ? s.oil : undefined,
  }));
  return {
    fights: [{ id: fightID, name: bossName(encounterID), encounterID, startTime: start, endTime: end, kill: true, friendlyPlayers: [7] }],
    masterData: { actors: [{ id: 7, name: s.name, server: 'Normal', subType: 'Rogue' }, { id: 9, name: 'Example Priest', server: 'Normal', subType: 'Priest' }], npcs: [{ id: 20, name: 'Sample Boss', subType: 'Boss' }, { id: 21, name: 'Sample Add', subType: 'NPC' }] },
    playerDetails: { data: { playerDetails: { dps: [{ id: 7, name: s.name, specs: [{ spec: 'Combat' }], combatantInfo: { gear } }] } } },
    output: { data: { entries: [
      { name: 'Melee', total: s.melee, hitCount: 200, critHitCount: 60 },
      ...s.spells.filter((x) => x[1]).map(([name, total]) => ({ name, total, hitCount: 40, critHitCount: 14 })),
    ] } },
    buffs: { data: { auras: [
      ...s.auras.map((a) => ({ guid: a.ability, name: a.name, totalUptime: s.duration })),
      { guid: 6774, name: 'Slice and Dice', totalUptime: s.duration * s.sliceUptime },
    ] } },
    deaths: { data: { entries: [] } },
    info: { data: [{ type: 'combatantinfo', sourceID: 7, auras: s.auras, gear, talentTree: s.talents.map(([nodeID, rank]) => ({ nodeID, rank })), ...s.stats }] },
    received: { data: (s.external ?? []).map((x) => ({ type: 'applybuff', timestamp: start + x.at, sourceID: 9, targetID: 7, ability: { guid: x.guid, name: x.name } })) },
    casts: { data: events },
    boss: { data: bossCasts(start, s) },
    windfury: { data: Array.from({ length: Math.floor((s.duration * s.windfury) / 2000) }, (_, i) => ({ type: 'damage', timestamp: start + 1000 + i * 2000, sourceID: i % 6 ? 9 : 7 })) },
    debuffs20: { data: { auras: s.debuffs.map(([name, part]) => ({ name, bands: [{ startTime: start, endTime: start + s.duration * part }] })) } },
  };
}

export async function demoGql(query, vars = {}) {
  if (query.startsWith('query Classes')) return { gameData: { classes: [{ id: 8, name: 'Rogue', slug: 'Rogue' }] } };
  if (query.startsWith('query Find')) return { characterData: { c0: character(query) } };
  if (query.startsWith('query Kills')) {
    return { characterData: { character: { name: 'Sample Rogue', encounterRankings: { difficulty: 0, ranks: kills(vars.encounter) } } } };
  }
  if (query.startsWith('query Top')) {
    const rankings = Array.from({ length: 30 }, (_, i) => ({
      name: i ? `Example Raider ${i + 1}` : 'Paragon Example', amount: 781 - i * 9, duration: (vars.encounter === 900003 ? 60_000 : 171_000) + i * 2500, bracketData: 64,
      report: { code: `demoTop${i}x${vars.encounter}`, fightID: 3 }, guild: { name: 'Sample Guild' },
    }));
    return { worldData: { encounter: { name: bossName(vars.encounter), characterRankings: { rankings } } } };
  }
  if (query.includes('reportData')) {
    const r = report(vars.code, vars);
    const ref = /^demoTop(\d+)x/.exec(vars.code);
    if (ref && ref[1] !== '0') r.masterData.actors[0].name = `Example Raider ${Number(ref[1]) + 1}`;
    return { reportData: { report: r } };
  }
  return { characterData: { character: character(query) } };
}

export async function demoItems(ids) {
  return new Map(ids.map((id) => {
    const slot = id % 100;
    const better = id >= 300;
    return [id, { effect: false, stats: { agility: 10 + slot + (better ? 4 : 0), stamina: 12 + (better ? 6 : 0), strength: better ? 7 : 0, crit: better && slot === 0 ? 1 : 0 } }];
  }));
}

export async function demoTalents() {
  const talent = (name, order, row, col, max, text, needs = []) => (
    { name, className: 'Rogue', tree: ['Assassination', 'Combat', 'Subtlety'][order], order, row, col, max, icon: null, text, needs });
  return {
    1: talent('Sample Strikes', 1, 0, 1, 5, 'Increases sample damage by 5%.'),
    2: talent('Sample Precision', 1, 0, 2, 5, 'Increases sample hit by 5%.'),
    3: talent('Sample Flurry', 1, 1, 1, 1, 'Attacks faster for 15 sec.', [1]),
    4: talent('Sample Sprint', 2, 0, 0, 2, 'Runs faster.'),
    5: talent('Sample Rush', 1, 2, 2, 1, 'Restores sample energy.', [3]),
    6: talent('Sample Poison', 0, 0, 1, 3, 'Poisons a sample.'),
  };
}
