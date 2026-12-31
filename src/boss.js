// What the boss did, and what each player pressed at the same moments.
const JOIN_S = 4; // The same ability again this soon is one burst, such as eight treants summoned in a row.
const LONGEST_CAST_S = 12;
const FILLER = 0.4; // Share of the fight. Anything going on for longer is the boss's normal attack.
const AFTER_S = 5;
const LATE_S = 8;

const one = (n) => Math.round(n * 10) / 10;

// Times are when the cast starts, because that is when players react.
export function readBossCasts(events, npcs, fight) {
  const bosses = new Map(npcs.filter((n) => n.subType === 'Boss').map((n) => [n.id, n.name]));
  // Some bosses use an invisible helper of the same name for part of their casts.
  const names = new Set(bosses.values());
  for (const n of npcs) if (names.has(n.name)) bosses.set(n.id, n.name);

  const open = new Map();
  const casts = [];
  for (const e of events) {
    const name = e.ability?.name;
    if (!bosses.has(e.sourceID) || !name || name.startsWith('[') || e.ability.guid === 1) continue;
    if (e.type !== 'cast' && e.type !== 'begincast') continue;
    const t = one((e.timestamp - fight.startTime) / 1000);
    const last = open.get(name);
    const joined = last && (t - last.end < JOIN_S || (last.casting && e.type === 'cast' && t - last.end < LONGEST_CAST_S));
    if (joined) {
      last.end = t;
      last.casting = e.type === 'begincast';
      if (!last.by.includes(bosses.get(e.sourceID))) last.by.push(bosses.get(e.sourceID));
      continue;
    }
    const cast = { t, end: t, name, by: [bosses.get(e.sourceID)], icon: e.ability.abilityIcon ?? null, casting: e.type === 'begincast' };
    open.set(name, cast);
    casts.push(cast);
  }
  const seconds = (fight.endTime - fight.startTime) / 1000;
  const busy = new Map();
  for (const c of casts) busy.set(c.name, (busy.get(c.name) ?? 0) + Math.max(1, c.end - c.t));
  return casts.filter((c) => busy.get(c.name) < seconds * FILLER)
    .map(({ casting, ...c }) => c).sort((a, b) => a.t - b.t);
}

// When each kind of add was active. What they cast matters less than that they are there.
const ADD_JOIN_S = 6;
export function readAdds(events, npcs, fight) {
  const bosses = new Set(npcs.filter((n) => n.subType === 'Boss').map((n) => n.name));
  const adds = new Map(npcs.filter((n) => !bosses.has(n.name) && !/^Environment$|Stalker/.test(n.name)).map((n) => [n.id, n.name]));
  const spans = [];
  const open = new Map();
  for (const e of events) {
    const name = adds.get(e.sourceID);
    if (!name || !e.ability?.name || e.ability.name.startsWith('[')) continue;
    const t = one((e.timestamp - fight.startTime) / 1000);
    const last = open.get(name);
    if (last && t - last.end < ADD_JOIN_S) {
      last.end = t;
      last.casts++;
    } else {
      open.set(name, { t, end: t, name, casts: 1 });
      spans.push(open.get(name));
    }
  }
  const seconds = (fight.endTime - fight.startTime) / 1000;
  const busy = new Map();
  for (const s of spans) busy.set(s.name, (busy.get(s.name) ?? 0) + s.end - s.t);
  return spans.filter((s) => busy.get(s.name) < seconds * FILLER);
}

export function mainAdds(you, top, most = 3) {
  const casts = new Map();
  for (const s of [...you.adds, ...top.adds]) casts.set(s.name, (casts.get(s.name) ?? 0) + s.casts);
  return [...casts].sort((a, b) => b[1] - a[1]).slice(0, most).map(([name]) => name);
}

// The rarest abilities are the mechanics people plan around, so those stay when a fight has too many to show.
export function mainAbilities(you, top, most = 8) {
  const rows = new Map();
  for (const c of [...you.boss, ...top.boss]) {
    const row = rows.get(c.name) ?? { name: c.name, icon: c.icon, uses: 0, first: c.t };
    row.uses++;
    row.first = Math.min(row.first, c.t);
    rows.set(c.name, row);
  }
  return [...rows.values()].sort((a, b) => a.uses - b.uses).slice(0, most)
    .sort((a, b) => a.first - b.first).map(({ name, icon }) => ({ name, icon }));
}

// Two kills never run on exactly the same clock, so match the boss's first, second, third use of each ability.
export function bossMoments(you, top, abilities) {
  const shown = new Set(abilities.map((a) => a.name));
  const during = (side, c) => side.timeline.filter((x) => x.t >= c.t - 0.5 && x.t <= c.end + AFTER_S).map((x) => x.name);
  const nth = (casts) => {
    const seen = new Map();
    return casts.map((c) => {
      seen.set(c.name, (seen.get(c.name) ?? 0) + 1);
      return [`${c.name}|${seen.get(c.name)}`, c];
    });
  };
  const theirs = new Map(nth(top.boss));
  const moments = [];
  for (const [key, c] of nth(you.boss)) {
    const other = theirs.get(key);
    if (!other || !shown.has(c.name)) continue;
    const last = moments.at(-1);
    // Abilities that always come together are one moment.
    if (last && Math.abs(c.t - last.you.t) < 1 && Math.abs(other.t - last.top.t) < 1) last.names.push(c.name);
    else moments.push({ names: [c.name], you: { t: c.t, pressed: during(you, c) }, top: { t: other.t, pressed: during(top, other) } });
  }
  return moments;
}

// Cooldowns and items the other player used sooner or more often. Spells pressed all fight long are not a matter of timing.
export function timingGaps(you, top) {
  const uses = (side) => {
    const map = new Map();
    for (const c of side.timeline) if (c.t >= 0) map.set(c.name, [...(map.get(c.name) ?? []), c.t]);
    return map;
  };
  const [mine, theirs] = [uses(you), uses(top)];
  const most = Math.max(2, Math.ceil(top.duration / 45_000));
  return [...theirs].flatMap(([name, times]) => {
    const own = mine.get(name);
    if (!own || times.length > most || own.length > most) return [];
    const late = one(own[0] - times[0]);
    const fewer = times.length - own.length;
    if (late < LATE_S && fewer < 1) return [];
    return [{ name, you: own, top: times, late, weight: Math.max(late, 0) + fewer * 30 }];
  }).sort((a, b) => b.weight - a.weight).slice(0, 4).map(({ weight, ...gap }) => gap);
}
