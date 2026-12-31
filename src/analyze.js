// Compares two performances on the same boss and explains the gap in plain language.
import { CATEGORIES, usesMana } from './consumables.js';
import { compareGear } from './gear.js';

const SLOTS = {
  0: 'head', 1: 'neck', 2: 'shoulder', 4: 'chest', 5: 'waist', 6: 'legs', 7: 'feet', 8: 'wrist', 9: 'hands',
  10: 'ring', 11: 'ring', 14: 'back', 15: 'main hand', 16: 'off hand', 17: 'ranged',
};
const MAX_TIPS = 5;

const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

function consumableTable(you, top) {
  return CATEGORIES.map(({ id, label }) => {
    const names = [...new Set([...you.consumables, ...top.consumables].filter((c) => c.category === id).map((c) => c.name))];
    const pick = (side, name) => {
      const c = side.consumables.find((x) => x.name === name);
      return c ? { atPull: c.atPull, uptime: c.uptime, uses: c.uses, times: c.times ?? [], from: c.from ?? [] } : null;
    };
    return { id, label, items: names.map((name) => ({ name, you: pick(you, name), top: pick(top, name) })) };
  });
}

const signed = (d) => `${d.amount > 0 ? '+' : '−'}${Math.abs(d.amount)}${d.percent ? '%' : ''} ${d.label}`;

export function analyze(you, top, metric, gearData) {
  const unit = metric === 'hps' ? 'HPS' : 'DPS';
  const verb = metric === 'hps' ? 'healing' : 'damage';
  const gap = top.perSecond - you.perSecond;
  const tips = [];
  // `weight` orders the tips by their approximate share of output, so the biggest win comes first.
  const tip = (weight, area, title, detail) => tips.push({ weight, area, title, detail });
  const consumables = consumableTable(you, top);
  const buffsKnown = you.hasPullSnapshot;

  if (you.deaths > top.deaths) {
    tip(100, 'Survival', 'Stay alive', `You died ${times(you.deaths)} in this kill. ${top.name} ${top.deaths ? `died ${times(top.deaths)}` : 'did not die'}. Time spent dead is ${verb} lost.`);
  }

  const castDrop = top.castsPerMinute ? 1 - you.castsPerMinute / top.castsPerMinute : 0;
  if (castDrop >= 0.08) {
    const pauses = you.pauses.count > top.pauses.count
      ? ` You had ${you.pauses.count} pause${you.pauses.count === 1 ? '' : 's'} of 5 seconds or more, ${you.pauses.seconds}s in total, against ${top.pauses.count}.`
      : '';
    tip(castDrop * 100, 'Activity', 'Cast more often',
      `You cast ${you.castsPerMinute} abilities a minute and ${top.name} cast ${top.castsPerMinute}.${pauses}`);
  }

  // What each ability contributes to the gap, and whether casts or damage per cast explains it.
  for (const theirs of top.abilities) {
    const mine = you.abilities.find((a) => a.name === theirs.name);
    const lost = theirs.perSecond - (mine?.perSecond ?? 0);
    const impact = top.perSecond ? (100 * lost) / top.perSecond : 0;
    if (impact < 3 || !theirs.casts) continue;
    if (!mine && !you.castCounts[theirs.name]) {
      tip(impact, 'Rotation', `Use ${theirs.name}`,
        `It was ${theirs.share}% of ${top.name}'s ${verb} and you never used it. Check your talents and action bars.`);
      // At least two casts short of their pace, so one cooldown in a longer fight does not count.
    } else if (mine && mine.castsPerMinute < theirs.castsPerMinute * 0.85
      && (theirs.castsPerMinute * you.duration) / 60000 - mine.casts >= 2) {
      tip(impact, 'Rotation', `Use ${theirs.name} more`,
        `You cast it ${mine.castsPerMinute} times a minute, against ${theirs.castsPerMinute}. That is worth up to ${Math.round(lost)} ${unit}.`);
    }
  }

  if (buffsKnown) {
    const value = { flask: 9, elixir: 6, food: 3, weapon: 5 };
    for (const [category, weight] of Object.entries(value)) {
      if (category === 'weapon' && !you.hasGear) continue;
      const items = consumables.find((c) => c.id === category).items;
      const theirs = items.filter((i) => i.top).map((i) => i.name);
      const mine = items.filter((i) => i.you).map((i) => i.name);
      if (!theirs.length) continue;
      const noun = { flask: 'a flask', elixir: 'elixirs', food: 'a food buff', weapon: 'a weapon oil or stone' }[category];
      if (!mine.length) {
        tip(weight, 'Consumables', `Bring ${noun}`, `You had none. ${top.name} used ${list(theirs)}.`);
      } else if (category === 'elixir' && mine.length < theirs.length) {
        const missing = items.filter((i) => i.top && !i.you).map((i) => i.name);
        tip(weight - 2, 'Consumables', 'Add another elixir',
          `You had ${list(mine)}. ${top.name} also had ${list(missing)}. Elixirs for different stats stack; two for the same stat do not.`);
      }
    }
  }
  const useCount = (side) => side.consumables.filter((c) => c.category === 'potion').reduce((n, c) => n + c.uses, 0);
  if (useCount(top) > useCount(you)) {
    const used = (side) => list(side.consumables.filter((c) => c.category === 'potion' && c.uses).map((c) => `${c.uses} × ${c.name}`));
    tip(5, 'Consumables', 'Use more potions', `You used ${used(you) || 'none'}. ${top.name} used ${used(top)}.`);
  }

  // Only buffs both players cast themselves: heals and procs from others are not theirs to keep up.
  for (const [name, wanted] of [['Innervate', usesMana(you.class)], ['Power Infusion', true], ['Bloodlust', true], ['Heroism', true]]) {
    const got = (side) => side.received.filter((r) => r.name === name);
    if (wanted && got(top).length > got(you).length) {
      const mine = got(you).length;
      const givers = [...new Set(got(top).map((r) => r.from))];
      const own = givers.every((g) => g === 'themselves');
      tip(4, 'Raid support', own ? `Use ${name} on yourself` : `Ask for ${name}`,
        `${top.name} got it ${times(got(top).length)}, from ${list(givers)}. You ${mine ? `got it ${times(mine)}` : 'did not get it'}.`);
    }
  }

  const missingUptime = top.otherBuffs
    .filter((b) => you.castCounts[b.name] && top.castCounts[b.name])
    .map((b) => ({ ...b, mine: you.otherBuffs.find((x) => x.name === b.name)?.uptime }))
    .filter((b) => b.mine !== undefined && b.uptime >= 40 && b.uptime - b.mine >= 15)
    .sort((a, b) => b.uptime - b.mine - (a.uptime - a.mine))[0];
  if (missingUptime) {
    tip((missingUptime.uptime - missingUptime.mine) / 6, 'Buff uptime', `Keep ${missingUptime.name} up`,
      `It was active for ${missingUptime.mine}% of your fight and ${missingUptime.uptime}% of ${top.name}'s.`);
  }

  if (metric === 'hps' && you.overhealPercent - top.overhealPercent >= 10) {
    tip((you.overhealPercent - top.overhealPercent) / 2, 'Healing', 'Cut your overhealing',
      `${you.overhealPercent}% of your healing landed on full health bars, against ${top.overhealPercent}%. Try lower ranks, or cancel heals that are no longer needed.`);
  }

  if (you.hasGear && top.hasGear) {
    const bare = you.gear.filter((g) => !g.enchanted && SLOTS[g.slot] && top.gear.some((t) => t.slot === g.slot && t.enchanted));
    if (bare.length) {
      tip(2 + bare.length, 'Gear', `Enchant your ${list([...new Set(bare.map((g) => SLOTS[g.slot]))])}`,
        `${top.name} has ${bare.length === 1 ? 'an enchant there and you do not' : 'enchants in those slots and you do not'}.`);
    }
  }

  const gear = compareGear(you, top, gearData);
  const upgrade = gear?.rankBy === 'worth' ? gear.biggest[0] : null;
  if (upgrade?.you) {
    const gain = upgrade.worth * gearData.weights.perPoint;
    tip((100 * gain) / top.perSecond, 'Gear', `Upgrade your ${upgrade.label.toLowerCase()} slot`,
      `${top.name}'s ${upgrade.top.name} has ${list(upgrade.diff.filter((d) => d.key !== 'armor').map(signed))} compared with your ${list(upgrade.replaces)}.`);
  }

  tips.sort((a, b) => b.weight - a.weight);

  const notes = [];
  if (!buffsKnown) notes.push("Your log has no buff snapshot from the pull, so some buffs may be missing here. That usually means the logger was out of range or Advanced Combat Logging was off.");
  if (!top.hasPullSnapshot) notes.push(`${top.name}'s log has no buff snapshot from the pull, so they may have had buffs that are not shown.`);
  if (you.itemLevel && top.itemLevel && top.itemLevel - you.itemLevel >= 3) {
    notes.push(`${top.name}'s average item level is ${top.itemLevel} and yours is ${you.itemLevel}. Some of the gap is gear.`);
  }
  if (Math.abs(you.duration - top.duration) / top.duration > 0.25) {
    notes.push(`Your kill took ${clock(you.duration)} and theirs took ${clock(top.duration)}. Cooldowns count for more in short fights, so numbers from different kill times do not compare evenly.`);
  }

  const uses = you.uses
    .map((g, i) => ({ label: g.label, always: g.always, you: g.times, top: top.uses[i].times }))
    .filter((g) => g.always || g.you.length || g.top.length);

  const chosen = tips.slice(0, MAX_TIPS).map(({ weight, ...rest }) => rest);
  const [mine, theirs] = [you.perSecond, top.perSecond].map((n) => Math.round(n).toLocaleString('en-US'));
  let summary;
  if (gap <= 0) {
    summary = `You matched or beat ${top.name} on this fight, with ${mine} ${unit} against ${theirs}.`;
  } else {
    const percent = Math.round((100 * gap) / top.perSecond);
    summary = `You did ${mine} ${unit}. ${top.name} did ${theirs}, so you are ${percent}% behind. `
      + (chosen.length
        ? 'Start with the first item below.'
        : 'Your casts and consumables were close to theirs, so the rest is most likely gear, crits or raid support.');
  }
  return { summary, tips: chosen, notes, consumables, uses, gear };
}
