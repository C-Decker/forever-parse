// Turns Warcraft Logs responses into the shapes the page needs.
import { AppError } from './wcl.js';
import { classify, countUses, EXTERNAL_BUFFS, tempEnchantName } from './consumables.js';
import { weightsFor } from './weights.js';
import { analyze } from './analyze.js';

const HEALER_SPECS = new Set(['Priest:Holy', 'Priest:Discipline', 'Paladin:Holy', 'Druid:Restoration', 'Shaman:Restoration']);
const PREPULL_MS = 30_000;
const KILL_TIME_WINDOW_MS = 10_000;
const WANTED_REFERENCES = 6; // Three to compare, and spares for logs that turn out to be private.
const MAX_RANKING_PAGES = 5;

const squash = (s) => String(s ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const isHealer = (cls, spec) => HEALER_SPECS.has(`${cls}:${spec}`);
const round = (n, digits = 0) => Number(Number(n || 0).toFixed(digits));

const CHANNELS = new Set(['Arcane Missiles', 'Blizzard', 'Mind Flay', 'Drain Life', 'Drain Mana', 'Drain Soul', 'Rain of Fire', 'Hellfire', 'Hurricane', 'Tranquility', 'Volley']);
const PROCS = new Set(['Missile Barrage', 'Eureka!', 'Analyzing Weaknesses']);

export function createService(gql, config, getItems = async () => new Map()) {
  async function classes() {
    const data = await gql('query Classes { gameData { classes { id name slug } } }');
    return new Map((data.gameData?.classes ?? []).map((c) => [c.id, c]));
  }

  function zoneQuery(metric) {
    return config.zones.map((z) => `z${z.id}: zoneRankings(zoneID: ${z.id}${metric ? `, metric: ${metric}` : ''})`).join('\n');
  }

  function readZones(character) {
    return config.zones.map((zone) => {
      const raw = character[`z${zone.id}`];
      const rankings = Array.isArray(raw?.rankings) ? raw.rankings : [];
      return {
        ...zone,
        metric: raw?.metric,
        bosses: rankings.map((r) => ({
          id: r.encounter.id,
          name: r.encounter.name,
          kills: r.totalKills || 0,
          best: r.rankPercent ?? null,
          median: r.medianPercent ?? null,
          bestAmount: r.bestAmount || 0,
          spec: r.bestSpec || r.spec || null,
        })),
      };
    });
  }

  async function findCharacter({ name, region, ruleset }) {
    const slugs = ruleset ? [ruleset] : config.rulesets;
    const lookups = slugs.map((_, i) =>
      `c${i}: character(name: $name, serverSlug: $s${i}, serverRegion: $region) { id name hidden classID server { name slug region { slug } } }`);
    const data = await gql(
      `query Find($name: String!, $region: String!, ${slugs.map((_, i) => `$s${i}: String!`).join(', ')}) { characterData { ${lookups.join('\n')} } }`,
      { name, region, ...Object.fromEntries(slugs.map((s, i) => [`s${i}`, s])) },
    );
    const found = Object.values(data.characterData ?? {}).find(Boolean);
    if (!found) {
      throw new AppError(404, 'CHARACTER_NOT_FOUND',
        `No logs found for "${name}" in ${region.toUpperCase()}. Use the full character name, first and last, and check the region. Characters only appear once someone has uploaded a log with them in it.`);
    }
    if (found.hidden) {
      throw new AppError(403, 'CHARACTER_HIDDEN', `${found.name} has hidden their rankings on Warcraft Logs.`);
    }
    return found;
  }

  async function latestParses(character, metric, bossIds) {
    const data = await gql(
      `query Recent($id: Int!, $metric: ReportRankingMetricType) { characterData { character(id: $id) { recentReports(limit: 3) { data {
        code title startTime zone { id } rankings(playerMetric: $metric) } } } } }`, { id: character.id, metric });
    const target = squash(character.name);
    const parses = [];
    for (const report of data.characterData?.character?.recentReports?.data ?? []) {
      if (!report || !config.zones.some((z) => z.id === report.zone?.id)) continue;
      for (const fight of report.rankings?.data ?? []) {
        if (!bossIds.has(fight.encounter?.id)) continue; // Skips whole-raid clears.
        const everyone = Object.values(fight.roles ?? {}).flatMap((r) => r?.characters ?? []);
        const me = everyone.find((c) => c.id === character.id) ?? everyone.find((c) => squash(c.name) === target);
        if (!me) continue;
        parses.push({
          code: report.code, fightId: fight.fightID, date: report.startTime,
          encounterId: fight.encounter.id, encounter: fight.encounter.name,
          spec: me.spec, amount: me.amount, percent: me.rankPercent ?? null, duration: fight.duration,
        });
      }
    }
    // Several raiders can log the same night, so drop repeats of the same kill.
    // Their clocks differ by a few milliseconds, and a logger who stood too far away misses damage,
    // so match on the length of the kill and keep the most complete log.
    const repeat = (a, b) => a.encounterId === b.encounterId && Math.abs(a.duration - b.duration) < 500;
    return parses
      .sort((a, b) => b.amount - a.amount)
      .filter((p, i, all) => all.findIndex((q) => repeat(p, q)) === i)
      .sort((a, b) => b.date - a.date || b.fightId - a.fightId)
      .slice(0, 12);
  }

  async function getCharacter(params) {
    const found = await findCharacter(params);
    const rankings = async (metric) => {
      const data = await gql(
        `query Zones($id: Int!) { characterData { character(id: $id) { ${zoneQuery(metric)} } } }`, { id: found.id });
      return readZones(data.characterData?.character ?? {});
    };
    const [classMap, initial] = await Promise.all([classes(), rankings(params.metric)]);
    const cls = classMap.get(found.classID);
    let zones = initial;
    let metric = params.metric;
    if (!metric) {
      const specs = zones.flatMap((z) => z.bosses.filter((b) => b.kills).map((b) => b.spec));
      const healing = specs.filter((s) => isHealer(cls?.slug, s)).length;
      metric = specs.length && healing > specs.length / 2 ? 'hps' : 'dps';
      if (zones.some((z) => z.bosses.length && z.metric && z.metric !== metric)) zones = await rankings(metric);
    }
    const latest = await latestParses(found, metric, new Set(zones.flatMap((z) => z.bosses.map((b) => b.id)))).catch((err) => {
      if (err.status === 429) throw err;
      return null; // The boss list still works without the recent list.
    });
    return {
      character: {
        id: found.id, name: found.name, class: cls?.name ?? null,
        region: found.server?.region?.slug ?? params.region, ruleset: found.server?.name ?? params.ruleset,
        url: `${config.baseUrl}/character/id/${found.id}`,
      },
      metric, latest, zones,
    };
  }

  async function getEncounter({ characterId, encounterId, metric, code, fightId }) {
    const data = await gql(
      `query Kills($id: Int!, $encounter: Int!, $metric: CharacterRankingMetricType) { characterData { character(id: $id) {
        name encounterRankings(encounterID: $encounter, metric: $metric) } } }`,
      { id: characterId, encounter: encounterId, metric });
    const character = data.characterData?.character;
    const raw = character?.encounterRankings;
    if (raw?.error) throw new AppError(502, 'WCL_ERROR', `Warcraft Logs: ${raw.error}`);
    const kills = (raw?.ranks ?? [])
      .filter((r) => r.report?.code)
      .map((r) => ({
        code: r.report.code, fightId: r.report.fightID, date: r.startTime, spec: r.spec, classId: r.class,
        amount: r.amount, percent: r.rankPercent ?? null, duration: r.duration, name: character.name,
      }))
      .sort((a, b) => b.date - a.date);
    if (!kills.length) {
      throw new AppError(404, 'NO_KILLS', 'No ranked kills on this boss yet. Only public, ranked kills can be compared.');
    }
    const selected = kills.find((k) => k.code === code && k.fightId === fightId) ?? kills[0];
    const cls = (await classes()).get(selected.classId);
    if (!cls) throw new AppError(502, 'WCL_ERROR', 'Warcraft Logs did not say which class this kill was played on.');

    // Page through the leaderboard, best first, until there are enough parses with a similar kill time.
    const isSimilar = (r) => Math.abs(r.duration - selected.duration) <= KILL_TIME_WINDOW_MS;
    const ranked = [];
    let encounterName;
    for (let page = 1; page <= MAX_RANKING_PAGES; page++) {
      const top = await gql(
        `query Top($encounter: Int!, $metric: CharacterRankingMetricType, $class: String, $spec: String, $difficulty: Int, $page: Int) {
          worldData { encounter(id: $encounter) { name
            characterRankings(metric: $metric, className: $class, specName: $spec, difficulty: $difficulty, page: $page) } } }`,
        { encounter: encounterId, metric, class: cls.slug, spec: selected.spec.replace(/\s/g, ''), difficulty: raw.difficulty || null, page });
      const board = top.worldData?.encounter?.characterRankings;
      if (board?.error) throw new AppError(502, 'WCL_ERROR', `Warcraft Logs: ${board.error}`);
      encounterName = top.worldData?.encounter?.name;
      for (const [i, r] of (board?.rankings ?? []).entries()) {
        if (!r.report?.code || squash(r.name) === squash(character.name)) continue;
        ranked.push({
          rank: (page - 1) * 100 + i + 1, name: r.name, code: r.report.code, fightId: r.report.fightID,
          amount: r.amount, duration: r.duration, itemLevel: r.bracketData || null, guild: r.guild?.name ?? null,
        });
      }
      if (!board?.hasMorePages || ranked.filter(isSimilar).length >= WANTED_REFERENCES) break;
    }
    const similar = ranked.filter(isSimilar);
    const distance = (r) => Math.abs(r.duration - selected.duration);
    const references = (similar.length ? similar : ranked.sort((a, b) => distance(a) - distance(b)).slice(0, 3)).slice(0, 10);
    return {
      encounter: { id: encounterId, name: encounterName },
      metric, class: cls.name, spec: selected.spec, kills, selected,
      references, similarKillTime: similar.length > 0,
    };
  }

  async function loadPerformance({ code, fightId, name }, metric) {
    const head = await gql(
      `query Fight($code: String!, $fights: [Int]) { reportData { report(code: $code) {
        fights(fightIDs: $fights) { id name encounterID startTime endTime kill friendlyPlayers }
        masterData { actors(type: "Player") { id name server subType } }
        playerDetails(fightIDs: $fights, includeCombatantInfo: true) } } }`, { code, fights: [fightId] });
    const report = head.reportData?.report;
    const fight = report?.fights?.[0];
    if (!fight) throw new AppError(404, 'LOG_UNAVAILABLE', 'That log is private, archived or no longer exists.');

    const present = new Set(fight.friendlyPlayers ?? []);
    const actors = (report.masterData?.actors ?? []).filter((a) => !present.size || present.has(a.id));
    const target = squash(name);
    const actor = actors.find((a) => squash(a.name) === target)
      // Raw logs store Forever names as First-Last-Ruleset-Region, so the surname can sit in the server field.
      ?? actors.find((a) => squash(`${a.name}${a.server}`).startsWith(target));
    if (!actor) throw new AppError(404, 'LOG_UNAVAILABLE', `${name} could not be found in that log.`);

    const args = 'fightIDs: $fights, sourceID: $source';
    // For buff events the API's sourceID means the player holding the buff, not the one who cast it.
    const query = `query Performance($code: String!, $fights: [Int], $source: Int!, $start: Float!, $end: Float!, $external: String!) { reportData { report(code: $code) {
      output: table(dataType: ${metric === 'hps' ? 'Healing' : 'DamageDone'}, ${args})
      buffs: table(dataType: Buffs, ${args})
      deaths: table(dataType: Deaths, fightIDs: $fights)
      info: events(dataType: CombatantInfo, ${args}, useAbilityIDs: false) { data }
      received: events(dataType: Buffs, ${args}, filterExpression: $external, useAbilityIDs: false, limit: 2000) { data }
      casts: events(dataType: Casts, sourceID: $source, startTime: $start, endTime: $end, limit: 10000, useAbilityIDs: false) { data }
    } } }`;
    const detail = (await gql(query, {
      code, fights: [fightId], source: actor.id, start: Math.max(0, fight.startTime - PREPULL_MS), end: fight.endTime,
      external: `ability.name in (${EXTERNAL_BUFFS.map((n) => `"${n}"`).join(', ')})`,
    })).reportData?.report;
    if (!detail?.output) throw new AppError(404, 'LOG_UNAVAILABLE', 'Warcraft Logs no longer serves the details of that log.');

    const details = Object.values(report.playerDetails?.data?.playerDetails ?? {}).flat().find((p) => p?.id === actor.id);
    const names = new Map((report.masterData?.actors ?? []).map((a) => [a.id, a.name]));
    return summarize({ code, fight, actor, details, detail, name, names });
  }

  function summarize({ code, fight, actor, details, detail, name, names }) {
    const duration = fight.endTime - fight.startTime;
    const seconds = duration / 1000;
    const casts = readCasts(detail.casts?.data ?? [], fight);

    const abilities = new Map();
    for (const e of detail.output.data?.entries ?? []) {
      const row = abilities.get(e.name) ?? { name: e.name, total: 0, overheal: 0, hits: 0, crits: 0 };
      row.total += e.total || 0;
      row.overheal += e.overheal || 0;
      row.hits += (e.hitCount || 0) + (e.tickCount || 0);
      row.crits += (e.critHitCount || 0) + (e.critTickCount || 0);
      abilities.set(e.name, row);
    }
    const total = [...abilities.values()].reduce((sum, a) => sum + a.total, 0);
    const overheal = [...abilities.values()].reduce((sum, a) => sum + a.overheal, 0);

    const info = (detail.info?.data ?? []).find((e) => e.sourceID === actor.id);
    const pullAuras = (info?.auras ?? []).map((a) => ({ id: a.ability, name: a.name ?? '' }));
    const gear = (Array.isArray(details?.combatantInfo?.gear) ? details.combatantInfo.gear : info?.gear ?? [])
      .map((g, i) => ({ ...g, slot: g.slot ?? i }));
    const worn = gear.filter((g) => g.id && g.itemLevel && g.slot !== 3 && g.slot !== 18);

    const auras = new Map();
    const add = (id, auraName, patch) => {
      const type = classify(id, auraName);
      const label = type?.name || auraName || `Spell #${id}`;
      const row = auras.get(label) ?? { name: label, category: type?.category ?? null, atPull: false, uptime: 0, uses: 0 };
      auras.set(label, Object.assign(row, patch(row)));
    };
    for (const a of pullAuras) add(a.id, a.name, () => ({ atPull: true }));
    for (const b of detail.buffs?.data?.auras ?? []) {
      add(b.guid, b.name, (row) => ({
        uptime: Math.max(row.uptime, Math.min(100, round((100 * b.totalUptime) / duration))),
      }));
    }
    for (const c of casts.items) {
      if (classify(c.id, c.name)?.category === 'potion') add(c.id, c.name, (row) => ({ uses: row.uses + 1, times: [...(row.times ?? []), c.t] }));
    }
    const received = readReceived(detail.received?.data ?? [], info?.auras ?? [], fight, actor.id, names);
    for (const r of received) {
      add(r.id, r.name, (row) => ({ uses: row.uses + 1, times: [...(row.times ?? []), r.t], from: [...new Set([...(row.from ?? []), r.from])] }));
    }
    for (const item of gear) {
      const oil = tempEnchantName(item);
      if (oil) add(0, oil, () => ({ category: 'weapon', atPull: true, uptime: 0 }));
    }
    const all = [...auras.values()];

    return {
      name, class: actor.subType, spec: details?.specs?.[0]?.spec ?? details?.icon?.split('-')[1] ?? null, duration, code, fightId: fight.id, encounterId: fight.encounterID,
      url: `${config.baseUrl}/reports/${code}?fight=${fight.id}&source=${actor.id}`,
      perSecond: round(total / seconds, 1),
      overhealPercent: total + overheal ? round((100 * overheal) / (total + overheal)) : 0,
      castsPerMinute: round((casts.count * 60) / seconds, 1),
      pauses: casts.pauses,
      castCounts: Object.fromEntries(casts.byName),
      deaths: (detail.deaths?.data?.entries ?? []).filter((d) => d.id === actor.id).length,
      itemLevel: worn.length ? round(worn.reduce((sum, g) => sum + g.itemLevel, 0) / worn.length, 1) : null,
      gear: gear.filter((g) => g.id).map((g) => ({
        slot: g.slot, name: g.name ?? `Item #${g.id}`, itemLevel: g.itemLevel ?? 0,
        enchanted: Boolean(g.permanentEnchant), enchant: g.permanentEnchantName ?? null, id: g.id,
      })),
      // Totals at the pull, so buffs, food and elixirs are already included.
      attributes: info?.intellect != null ? info : null,
      uses: countUses(casts.items, actor.subType),
      received,
      timeline: casts.timeline,
      abilities: [...abilities.values()].map((a) => ({
        name: a.name, perSecond: round(a.total / seconds, 1), share: total ? round((100 * a.total) / total, 1) : 0,
        castsPerMinute: round(((casts.byName.get(a.name) ?? 0) * 60) / seconds, 1), casts: casts.byName.get(a.name) ?? 0,
        critPercent: a.hits ? round((100 * a.crits) / a.hits) : 0,
      })).sort((a, b) => b.perSecond - a.perSecond),
      consumables: all.filter((a) => a.category),
      otherBuffs: all.filter((a) => !a.category && a.uptime > 0),
      // Without this snapshot, a buff that never refreshed could be absent from the log entirely.
      hasPullSnapshot: Boolean(info?.auras?.length),
      hasGear: gear.some((g) => g.id),
    };
  }

  // Buffs like Innervate, with who cast them. Ones already running at the pull only show in the snapshot.
  function readReceived(events, pullAuras, fight, actorId, names) {
    const giver = (id) => (id === actorId ? 'themselves' : names.get(id) ?? 'someone in the raid');
    const wanted = (id, name) => classify(id, name)?.category === 'external';
    return [
      ...pullAuras.filter((a) => wanted(a.ability, a.name ?? '')).map((a) => ({ id: a.ability, name: a.name, t: 0, from: giver(a.source) })),
      ...events.filter((e) => e.type === 'applybuff' && e.targetID === actorId && wanted(e.ability?.guid, e.ability?.name ?? '')).map((e) => ({
        id: e.ability.guid, name: e.ability.name, t: round((e.timestamp - fight.startTime) / 1000, 1), from: giver(e.sourceID),
      })),
    ];
  }

  function readCasts(events, fight) {
    const byName = new Map();
    let channel = null;
    const items = [];
    const times = [];
    const timeline = [];
    for (const e of events) {
      const id = e.ability?.guid ?? e.abilityGameID;
      const abilityName = e.ability?.name ?? '';
      if (id === 1 || id === 75) continue; // Auto attack and Auto Shot
      if (e.type === 'cast') {
        const item = classify(id, abilityName);
        const isItem = item?.category === 'potion';
        const t = round((e.timestamp - fight.startTime) / 1000, 1);
        // Procs are logged as casts, but nobody pressed them.
        if (PROCS.has(abilityName)) continue;
        // A channel logs every tick as a cast. Count the whole channel once.
        if (CHANNELS.has(abilityName)) {
          const tick = channel?.name === abilityName && e.timestamp - channel.last < 1300;
          if (tick) {
            channel.last = e.timestamp;
            channel.entry.end = t;
            times.push(e.timestamp);
            continue;
          }
        }
        // Some items log two spells for one use, such as mana gems.
        if (isItem && items.some((i) => i.name === item.name && Math.abs(i.t - t) < 1)) continue;
        const entry = { t, name: isItem ? item.name : abilityName, item: isItem };
        timeline.push(entry);
        if (CHANNELS.has(abilityName)) channel = { name: abilityName, last: e.timestamp, entry };
        if (isItem) items.push({ id, name: item.name, t });
        else if (e.timestamp >= fight.startTime) byName.set(abilityName, (byName.get(abilityName) ?? 0) + 1);
      }
      if (e.timestamp >= fight.startTime) times.push(e.timestamp);
    }
    times.sort((a, b) => a - b);
    timeline.sort((a, b) => a.t - b.t);
    let count = 0;
    let seconds = 0;
    const list = [];
    const edges = [fight.startTime, ...times, fight.endTime];
    if (times.length) {
      for (let i = 1; i < edges.length; i++) {
        const gap = edges[i] - edges[i - 1];
        if (gap >= 5000) {
          count++;
          seconds += gap / 1000;
          list.push([edges[i - 1], edges[i]].map((at) => round((at - fight.startTime) / 1000, 1)));
        }
      }
    }
    return { byName, items, timeline, count: [...byName.values()].reduce((a, b) => a + b, 0), pauses: { count, seconds: round(seconds), list } };
  }

  async function compare({ you, top, metric }) {
    const [mine, theirs] = await Promise.all([
      loadPerformance(you, metric),
      loadPerformance(top, metric).catch((err) => {
        if (err.code === 'LOG_UNAVAILABLE') throw new AppError(404, 'REFERENCE_UNAVAILABLE', `${top.name}'s log can't be read: ${err.message}`);
        throw err;
      }),
    ]);
    if (mine.encounterId !== theirs.encounterId) {
      throw new AppError(400, 'DIFFERENT_BOSS', 'Those two logs are from different bosses.');
    }
    const items = await getItems([...mine.gear, ...theirs.gear].map((g) => g.id));
    return { metric, you: mine, top: theirs, ...analyze(mine, theirs, metric, { items, weights: weightsFor(mine.class, mine.spec) }) };
  }

  return { getCharacter, getEncounter, compare };
}
