// Buffs a player had from the raid, with their uptime.

// The group version of a buff does the same as the single one, so both count as one row.
const SAME = [
  [/^(prayer of fortitude|power word: fortitude)$/i, 'Fortitude'],
  [/^(prayer of spirit|divine spirit)$/i, 'Divine Spirit'],
  [/^(prayer of shadow protection|shadow protection)$/i, 'Shadow Protection'],
  [/^(arcane brilliance|arcane intellect)$/i, 'Arcane Intellect'],
  [/^(gift|mark) of the wild$/i, 'Mark of the Wild'],
];
const plain = (name) => SAME.find(([pattern]) => pattern.test(name))?.[1] ?? name.replace(/^Greater (?=Blessing)/i, '');

const WINDFURY_GAP_MS = 10_000;
const ALWAYS = 95; // Percent. Above this, a buff was up the whole fight for all that matters.

// Logs never show Windfury Totem as a buff, only the extra attacks it gives. A raid gets about one a second,
// so ten seconds without any means the totem was not working. Other totems leave no trace that can be timed.
export function readWindfury(events, fight, playerId) {
  const hits = events.filter((e) => e.timestamp >= fight.startTime && e.timestamp <= fight.endTime);
  if (!hits.length) return { uptime: 0, attacks: 0 };
  const times = [fight.startTime, ...hits.map((e) => e.timestamp).sort((a, b) => a - b), fight.endTime];
  const up = times.slice(1).reduce((sum, t, i) => sum + (t - times[i] <= WINDFURY_GAP_MS ? t - times[i] : 0), 0);
  return { uptime: Math.round((100 * up) / (fight.endTime - fight.startTime)), attacks: hits.filter((e) => e.sourceID === playerId).length };
}

export function compareRaidBuffs(you, top) {
  const read = (side) => {
    const map = new Map();
    for (const c of side.consumables) {
      if (c.category !== 'raid') continue;
      const name = plain(c.name);
      const old = map.get(name);
      map.set(name, { uptime: Math.max(c.uptime, old?.uptime ?? 0), atPull: c.atPull || Boolean(old?.atPull), icon: c.icon ?? old?.icon ?? null });
    }
    return map;
  };
  const [mine, theirs] = [read(you), read(top)];
  const cell = (side, buff) => (buff ? { uptime: buff.uptime, atPull: buff.atPull } : { uptime: 0, atPull: false, unknown: !side.hasPullSnapshot });
  const all = [...new Set([...mine.keys(), ...theirs.keys()])].map((name) => ({
    name, icon: (mine.get(name)?.icon ?? theirs.get(name)?.icon) ?? null, you: cell(you, mine.get(name)), top: cell(top, theirs.get(name)),
  }));
  const steady = (b) => b.you.uptime >= ALWAYS && b.top.uptime >= ALWAYS;
  return {
    // Only for players who swing a weapon: everyone else gets nothing from it.
    windfury: you.windfury.attacks || top.windfury.attacks ? { you: you.windfury, top: top.windfury } : null,
    rows: all.filter((b) => !steady(b)).sort((a, b) => Math.abs(b.top.uptime - b.you.uptime) - Math.abs(a.top.uptime - a.you.uptime) || a.name.localeCompare(b.name)),
    both: all.filter(steady).map((b) => b.name).sort(),
  };
}
