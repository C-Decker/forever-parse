import { parseEnchant } from './items.js';

// Slot-by-slot gear comparison.

const SLOTS = [
  [0, 'Head'], [1, 'Neck'], [2, 'Shoulder'], [14, 'Back'], [4, 'Chest'], [8, 'Wrist'], [9, 'Hands'], [5, 'Waist'],
  [6, 'Legs'], [7, 'Feet'], [10, 'Ring'], [11, 'Ring'], [12, 'Trinket'], [13, 'Trinket'], [15, 'Main hand'], [16, 'Off hand'], [17, 'Ranged'],
];
const PAIRS = [[10, 11], [12, 13]];

const ATTRIBUTES = [
  ['strength', 'Strength'], ['agility', 'Agility'], ['stamina', 'Stamina'], ['intellect', 'Intellect'],
  ['spirit', 'Spirit'], ['armor', 'Armor'], ['critSpell', 'Crit rating'],
];

// The same ring or trinket can sit in either slot, so line up shared items before comparing.
function aligned(yours, theirs) {
  const bySlot = new Map(theirs.map((g) => [g.slot, g]));
  for (const [a, b] of PAIRS) {
    const mine = (slot) => yours.find((g) => g.slot === slot)?.id;
    const crossed = (bySlot.get(b)?.id && mine(a) === bySlot.get(b).id) || (bySlot.get(a)?.id && mine(b) === bySlot.get(a).id);
    const straight = (mine(a) && mine(a) === bySlot.get(a)?.id) || (mine(b) && mine(b) === bySlot.get(b)?.id);
    if (crossed && !straight) {
      const [first, second] = [bySlot.get(a), bySlot.get(b)];
      bySlot.set(a, second);
      bySlot.set(b, first);
    }
  }
  return bySlot;
}

// Shown in this order. The last field marks percentages.
const STAT_LABELS = [
  ['strength', 'Strength'], ['agility', 'Agility'], ['stamina', 'Stamina'], ['intellect', 'Intellect'], ['spirit', 'Spirit'],
  ['attackPower', 'attack power'], ['rangedAttackPower', 'ranged attack power'], ['spellDamage', 'spell power'], ['healing', 'healing'],
  ['fireDamage', 'fire damage'], ['frostDamage', 'frost damage'], ['shadowDamage', 'shadow damage'], ['natureDamage', 'nature damage'],
  ['arcaneDamage', 'arcane damage'], ['holyDamage', 'holy damage'], ['crit', 'crit', true], ['meleeCrit', 'melee and ranged crit', true],
  ['spellCrit', 'spell crit', true], ['hit', 'hit', true], ['spellHit', 'spell hit', true], ['haste', 'haste', true],
  ['expertise', 'expertise', true], ['mp5', 'mana per 5 sec'], ['defense', 'defense'], ['weaponDps', 'weapon DPS'], ['armor', 'armor'],
];

function difference(mine = {}, theirs = {}) {
  return STAT_LABELS.map(([key, label, percent]) => ({ key, label, percent: Boolean(percent), amount: Number(((theirs[key] ?? 0) - (mine[key] ?? 0)).toFixed(1)) }))
    .filter((d) => d.amount);
}
const worth = (diff, weights) => diff.reduce((sum, d) => sum + d.amount * (weights.stats[d.key] ?? 0), 0);

// Everything the worn items and their enchants add up to. Weapon damage is left out: it is not a sum.
export function gearStats(side, items) {
  const total = {};
  for (const g of side.gear) {
    for (const stats of [items.get(g.id)?.stats ?? {}, parseEnchant(g.enchant)]) {
      for (const [key, n] of Object.entries(stats)) if (key !== 'weaponDps') total[key] = (total[key] ?? 0) + n;
    }
  }
  return total;
}

// Stats the spec has no use for, such as Spirit on a Rogue, only bury the ones that matter.
const ALWAYS = ['stamina', 'armor', 'hit', 'expertise'];
export function statRows(you, top, items, weights) {
  const [mine, theirs] = [gearStats(you, items), gearStats(top, items)];
  const caster = Boolean(weights && (weights.stats.spellDamage || weights.stats.healing));
  // Crit and hit that only work for spells, or only for attacks, count when the spec uses that kind.
  const fold = weights ? (caster ? { spellCrit: 'crit', spellHit: 'hit' } : { meleeCrit: 'crit' }) : {};
  for (const side of [mine, theirs]) {
    for (const [from, to] of Object.entries(fold)) if (side[from]) side[to] = (side[to] ?? 0) + side[from];
  }
  const useful = ([key]) => !weights || (!['meleeCrit', 'spellCrit', 'spellHit'].includes(key)
    && (Boolean(weights.stats[key]) || (ALWAYS.includes(key) && !(caster && key === 'expertise'))));
  return STAT_LABELS.filter(([key]) => key !== 'weaponDps').filter(useful).map(([key, label, percent]) => {
    const [a, b] = [mine, theirs].map((s) => Number((s[key] ?? 0).toFixed(1)));
    return { key, label, percent: Boolean(percent), you: a, top: b, matters: Math.abs((b - a) * (weights?.stats[key] ?? 0)) };
  });
}

export function compareGear(you, top, { items = new Map(), weights = null } = {}) {
  if (!you.hasGear || !top.hasGear) return null;
  const mine = new Map(you.gear.map((g) => [g.slot, g]));
  const theirs = aligned(you.gear, top.gear);
  const add = (...ids) => {
    const total = {};
    for (const id of ids) for (const [k, v] of Object.entries(items.get(id)?.stats ?? {})) total[k] = (total[k] ?? 0) + v;
    return total;
  };
  // A two-hander replaces both weapon slots, so those are compared together.
  const twoHander = Boolean(mine.get(16)) !== Boolean(theirs.get(16)) && mine.has(15) && theirs.has(15);
  const slots = SLOTS.map(([slot, label]) => {
    const a = mine.get(slot) ?? null;
    const b = theirs.get(slot) ?? null;
    const same = Boolean(a && b && a.id === b.id);
    const withOffHand = twoHander && slot === 15;
    const merged = twoHander && slot === 16;
    const [offA, offB] = withOffHand ? [mine.get(16), theirs.get(16)] : [];
    // An empty slot counts as zero, but an item whose stats could not be read must not.
    const known = (g) => !g || items.has(g.id);
    const readable = !merged && [a, b, offA, offB].every(known);
    const diff = readable && (!same || withOffHand) ? difference(add(a?.id, offA?.id), add(b?.id, offB?.id)) : null;
    return {
      label, you: a, top: b, same, levels: a && b ? b.itemLevel - a.itemLevel : null, diff,
      worth: diff && weights ? Math.round(worth(diff, weights)) : null,
      merged, withOffHand, replaces: [a, offA].filter(Boolean).map((g) => g.name),
      effect: !same && Boolean(items.get(b?.id)?.effect),
      yourEffect: !same && [a, offA].some((g) => items.get(g?.id)?.effect),
    };
  }).filter((s) => s.you || s.top);
  // Losing an unscored effect could cancel the gain, so those slots are not called upgrades.
  // Rank by what the stats are worth to the spec. Without weights, item level is the best guide left.
  const rankBy = weights && slots.some((s) => s.worth) ? 'worth' : 'levels';
  const biggest = slots.filter((s) => !s.same && s.top && s[rankBy] > 0 && !(rankBy === 'worth' && s.yourEffect)).sort((a, b) => b[rankBy] - a[rankBy]).slice(0, 3);
  const compared = slots.filter((s) => s.diff);
  const totals = {};
  for (const s of compared) for (const d of s.diff) if (d.key !== 'weaponDps') totals[d.key] = (totals[d.key] ?? 0) + d.amount;
  const totalDiff = difference({}, totals);
  const totalWorth = weights && compared.length ? Math.round(worth(totalDiff, weights)) : null;
  const attributes = you.attributes && top.attributes
    ? ATTRIBUTES.map(([key, label]) => ({ label, you: you.attributes[key] ?? 0, top: top.attributes[key] ?? 0 })).filter((a) => a.you || a.top)
    : [];
  return {
    stats: statRows(you, top, items, weights),
    statsUnread: [you, top].map((s) => s.gear.filter((g) => !items.has(g.id)).length),
    rankBy, totalDiff, totalWorth,
    weights: weights && { build: weights.build, unit: weights.unit, gain: weights.gain, estimate: Math.round((totalWorth ?? 0) * weights.perPoint) },
    unread: slots.filter((s) => !s.same && !s.diff && !s.merged).length,
    slots, biggest, attributes, different: slots.filter((s) => !s.same).length,
  };
}
