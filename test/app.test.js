import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { createWclClient } from '../src/wcl.js';
import { createService } from '../src/service.js';
import { createApp } from '../src/server.js';
import { createLimiter } from '../src/limit.js';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createItemSource, parseEnchant, parseTooltip } from '../src/items.js';
import { createTalentSource, parseTalents } from '../src/talents.js';
import { compareRaidBuffs, readWindfury } from '../src/raid-buffs.js';
import { bossIds, readDebuffs } from '../src/debuffs.js';
import { itemFiles } from '../src/item-files.js';
import { weightsFor } from '../src/weights.js';
import { compareGear } from '../src/gear.js';
import { bossMoments, mainAbilities, mainAdds, readAdds, readBossCasts, timingGaps } from '../src/boss.js';
import { classify } from '../src/consumables.js';
import { demoGql, demoItems } from '../src/demo.js';

const key = { ...config, clientId: 'id', clientSecret: 'secret' };
const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const isToken = (url) => String(url).endsWith('/oauth/token');
const service = (gql = demoGql) => createService(gql, config, demoItems);
const pair = { you: { code: 'demoYou1x900001', fightId: 4, name: 'Sample Rogue' }, top: { code: 'demoTop0x900001', fightId: 3, name: 'Paragon Example' }, metric: 'dps' };

// Rewrites the report of one side before the service sees it.
const patched = (prefix, change) => async (query, vars) => {
  const data = await demoGql(query, vars);
  if (vars?.code?.startsWith(prefix)) change(data.reportData.report);
  return data;
};

test('client signs in once, reuses the token and caches answers', async () => {
  const calls = [];
  const gql = createWclClient(key, async (url) => {
    calls.push(String(url));
    return isToken(url) ? reply(200, { access_token: 't', expires_in: 3600 }) : reply(200, { data: { ok: 1 } });
  });
  await Promise.all([gql('a'), gql('b')]);
  await gql('a');
  assert.equal(calls.filter(isToken).length, 1);
  assert.equal(calls.length, 3);
});

test('client explains the opt-in, limit and missing-key failures', async () => {
  const failing = (res) => createWclClient(key, async (url) => (isToken(url) ? reply(200, { access_token: 't', expires_in: 3600 }) : res()));
  await assert.rejects(failing(() => reply(401, 'the API key must be opted into the new API rate limits'))('q'), { code: 'OPT_IN_REQUIRED' });
  await assert.rejects(failing(() => reply(404, { message: '' }))('q'), { code: 'API_REFUSED' });
  const busy = (times, wait = '0') => {
    let left = times;
    return failing(() => (left-- > 0 ? new Response('', { status: 429, headers: { 'retry-after': wait } }) : reply(200, { data: { ok: 1 } })));
  };
  assert.equal((await busy(3)('q')).ok, 1, 'a short burst limit is retried');
  await assert.rejects(busy(4)('q'), { code: 'RATE_LIMITED' });
  await assert.rejects(busy(1, '1500')('q'), { message: /Try again in 25 minutes/ });
  await assert.rejects(failing(() => reply(200, {
    data: { characterData: { character: { name: 'A', encounterRankings: null } } }, errors: [{ message: 'no database points remaining' }],
  }))('q'), { code: 'RATE_LIMITED' });
  await assert.rejects(createWclClient({ ...config, clientId: '' })('q'), { code: 'NOT_CONFIGURED' });
});

test('the server hands browsers a token, never the secret', async (t) => {
  const gql = createWclClient(key, async () => reply(200, { access_token: 'pass', expires_in: 3600 }));
  const server = createApp(service(), { getToken: gql.token }).listen(0);
  t.after(() => server.close());
  await new Promise((r) => server.once('listening', r));
  const base = `http://localhost:${server.address().port}`;
  const body = await (await fetch(`${base}/api/token`)).json();
  assert.deepEqual(Object.keys(body).sort(), ['expires', 'value']);
  assert.equal(body.value, 'pass');
  const settings = await (await fetch(`${base}/api/config`)).text();
  assert.ok(settings.includes('direct') && !settings.includes('secret'));
  assert.equal((await fetch(`${base}/lib/config.js`)).status, 404);

  const seen = [];
  const browser = createWclClient({ baseUrl: 'https://x', requestToken: async () => body }, async (url, { headers }) => {
    seen.push([url, headers.authorization]);
    return reply(200, { data: { ok: 1 } });
  });
  await browser('q');
  assert.deepEqual(seen, [['https://x/api/v2/client', 'Bearer pass']]);
});

test('client sends two requests at a time, and stops asking while blocked', async () => {
  let [now, most, sent] = [0, 0, 0];
  const gql = createWclClient(key, async (url) => {
    if (isToken(url)) return reply(200, { access_token: 't', expires_in: 3600 });
    most = Math.max(most, ++now);
    await new Promise((resolve) => { setTimeout(resolve, 2); });
    now--;
    return reply(200, { data: { ok: 1 } });
  });
  await Promise.all([1, 2, 3, 4, 5, 6].map((n) => gql('q', { n })));
  assert.equal(most, 2);

  const blocked = createWclClient(key, async (url) => {
    if (isToken(url)) return reply(200, { access_token: 't', expires_in: 3600 });
    sent++;
    return new Response('', { status: 429, headers: { 'retry-after': '1500' } });
  });
  for (const n of [1, 2, 3]) await assert.rejects(blocked('q', { n }), { code: 'RATE_LIMITED' });
  assert.equal(sent, 1);
});

test('client remembers finished fights for longer, and forgets the oldest when full', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  let sent = 0;
  const api = async (url) => {
    if (isToken(url)) return reply(200, { access_token: 't', expires_in: 1e6 });
    sent++;
    return reply(200, { data: { text: 'x'.repeat(100) } });
  };
  const count = async (gql, ...queries) => { sent = 0; for (const [q, v] of queries) await gql(q, v); return sent; };
  const gql = createWclClient(key, api);
  const [fight, find] = [['query Fight { a }', {}], ['query Find { a }', {}]];
  assert.equal(await count(gql, fight, find, fight, find), 2);
  t.mock.timers.tick(60 * 60 * 1000);
  assert.equal(await count(gql, fight), 0);
  assert.equal(await count(gql, find), 1);
  const small = createWclClient(key, api, 300);
  const page = (n) => ['query Top { a }', { n }];
  assert.equal(await count(small, page(1), page(2), page(1), page(3)), 3);
  assert.equal(await count(small, page(1), page(3)), 0);
  assert.equal(await count(small, page(2)), 1);
});

test('client keeps usable data when one lookup fails', async () => {
  const gql = createWclClient(key, async (url) => (isToken(url)
    ? reply(200, { access_token: 't', expires_in: 3600 })
    : reply(200, { data: { characterData: { c0: null, c1: { id: 5 } } }, errors: [{ message: 'no such server' }] })));
  assert.equal((await gql('q')).characterData.c1.id, 5);
});

test('buffs are recognised by id, by name, or left alone', () => {
  assert.deepEqual(classify(17628, 'Supreme Power'), { category: 'flask', name: 'Flask of Supreme Power' });
  assert.equal(classify(999999, 'Flask of Natural Aggression').category, 'flask');
  assert.equal(classify(999999, 'Major Spellblasting Potion').category, 'potion');
  assert.equal(classify(22888, '').category, 'world');
  assert.equal(classify(6774, 'Slice and Dice'), null);
});

test('character lookup finds the ruleset that matches', async () => {
  let vars;
  const gql = async (q, v) => {
    if (!q.startsWith('query Find')) return demoGql(q, v);
    vars = v;
    const { characterData } = await demoGql(q, v);
    return { characterData: { c0: null, c1: characterData.c0 } };
  };
  const result = await service(gql).getCharacter({ name: 'Sample Rogue', region: 'us' });
  assert.equal(vars.s1, 'pvp');
  assert.equal(result.metric, 'dps');
  await assert.rejects(service(async () => ({ characterData: { c0: null } })).getCharacter({ name: 'x', region: 'us' }), { code: 'CHARACTER_NOT_FOUND' });
});

test('encounter lists newest kill first with one group of parses from each rank range', async () => {
  const e = await service().getEncounter({ characterId: 1, encounterId: 900001, metric: 'dps' });
  assert.ok(e.kills[0].date > e.kills[1].date);
  assert.equal(e.selected.code, 'demoYou1x900001');
  const { rank, speed } = e.picks;
  const gap = (r) => Math.abs(r.duration - e.selected.duration);
  assert.deepEqual([rank.similar, rank.stretched, rank.groups.length, speed.similar, speed.groups.length], [true, false, 2, true, 3]);
  assert.ok(rank.groups.flat().every((r) => gap(r) <= 30_000 && r.amount > e.selected.amount));
  assert.ok(speed.groups.flat().every((r) => gap(r) <= 10_000 && r.amount > e.selected.amount));
  assert.deepEqual(speed.groups.map((g) => g[0].rank), [6, 7, 8], 'best first');
  const none = (await service().getEncounter({ characterId: 1, encounterId: 900003, metric: 'dps' })).picks;
  assert.deepEqual([none.rank.similar, none.rank.groups.length, none.speed.similar, none.speed.groups.length], [false, 2, false, 3]);
});

test('opponents come from ranks 1-5 and 20-30, within 30 seconds, and never did worse', async () => {
  // Rank n did 1000 - n. The kill being compared did 512 in 192 seconds unless moved.
  const picks = async (mine, late = () => 0, count = 100) => {
    const gql = async (q, v) => {
      if (q.startsWith('query Kills')) {
        const data = await demoGql(q, v);
        data.characterData.character.encounterRankings.ranks[0].amount = 1000 - mine;
        return data;
      }
      if (!q.startsWith('query Top')) return demoGql(q, v);
      const rankings = Array.from({ length: count }, (_, i) => ({
        name: i + 1 === mine ? 'Sample Rogue' : `P${i + 1}`, amount: 999 - i, duration: 192_000 + late(i + 1) * 1000, report: { code: 'abc', fightID: 1 } }));
      return { worldData: { encounter: { name: 'B', characterRankings: { hasMorePages: false, rankings } } } };
    };
    const e = await service(gql).getEncounter({ characterId: 1, encounterId: 900001, metric: 'dps' });
    const { groups, similar, stretched } = e.picks.rank;
    return { first: groups.map((g) => g[0].rank), all: groups.flat().map((r) => r.rank), similar, stretched, othersRanked: e.othersRanked, speed: e.picks.speed.groups.flat().map((r) => r.rank) };
  };
  const has = (list, from, to) => list.every((r) => r >= from && r <= to);
  let p = await picks(80);
  assert.ok(has([p.first[0]], 1, 5) && has([p.first[1]], 20, 30) && p.first.length === 2);
  p = await picks(5);
  assert.deepEqual([p.all.sort(), p.speed.sort()], [[1, 2, 3, 4], [1, 2, 3, 4]], 'rank 5 only meets 1 to 4');
  assert.equal(p.first.length, 1);
  p = await picks(22);
  assert.ok(p.first.length === 2 && has([p.first[1]], 20, 21), 'rank 22 meets 20 or 21, not 23');
  assert.equal((await picks(12)).first.length, 1, 'nobody at 20 to 30 did better than rank 12');
  p = await picks(1);
  assert.deepEqual([p.all, p.othersRanked], [[], true]);
  assert.deepEqual((await picks(80, (n) => (n === 3 ? 30 : n === 27 ? -30 : 31))).first, [3, 27], '30 seconds counts, 31 does not');
  assert.deepEqual((await picks(80, (n) => (n < 9 || (n > 17 && n < 33) ? 60 : 0))).first, [9, 17], 'nearest rank when a range has no match');
  p = await picks(80, (n) => (n < 57 ? 60 : 0));
  assert.deepEqual([p.first, p.stretched], [[57, 58], true], 'still two when nobody is near ranks 1 to 5');
  assert.deepEqual((await picks(80, (n) => (n < 13 ? 60 : 0))).first, [13, 20], 'an empty range does not cost the other its place');
  p = await picks(80, (n) => 40 + n);
  assert.deepEqual([p.first, p.similar], [[1, 2], false], 'closest kill times when none are within 30 seconds');
});

test('leaderboard is paged until kill times match', async () => {
  const pages = [];
  const gql = async (q, v) => {
    if (!q.startsWith('query Top')) return demoGql(q, v);
    pages.push(v.page);
    const rankings = Array.from({ length: 100 }, (_, i) => ({ name: `P${v.page}-${i}`, amount: 999, duration: v.page === 3 ? 195_000 : 90_000, report: { code: 'abc', fightID: 1 } }));
    return { worldData: { encounter: { name: 'B', characterRankings: { hasMorePages: true, rankings } } } };
  };
  const e = await service(gql).getEncounter({ characterId: 1, encounterId: 900001, metric: 'dps' });
  assert.deepEqual(pages, [1, 2, 3]);
  assert.equal(e.picks.rank.groups[0][0].rank, 201);
});

test('comparison reports consumables and the reasons for the gap', async () => {
  const r = await service().compare(pair);
  const item = (cat, name) => r.consumables.find((c) => c.id === cat).items.find((i) => i.name === name);
  assert.equal(item('flask', 'Flask of Supreme Power').you, null);
  assert.equal(item('flask', 'Flask of Supreme Power').top.atPull, true);
  assert.equal(item('potion', 'Thistle Tea').top.uses, 1, 'pre-pull use counts');
  assert.equal(item('weapon', 'Elemental Sharpening Stone').you, null);
  const titles = r.tips.map((t) => t.title);
  assert.ok(titles.includes('Cast more often'));
  assert.ok(titles.includes('Bring a flask'));
  assert.ok(r.tips.length <= 5);
  assert.match(r.summary, /% behind/);
});

test('one cooldown each in fights of different length is not a rotation problem', async () => {
  const flurry = (count) => (rep) => {
    rep.output.data.entries.push({ name: 'Blade Flurry', total: 20_000 * count, hitCount: 5 });
    rep.casts.data = rep.casts.data.filter((e) => e.ability.name !== 'Blade Flurry');
    for (let i = 0; i < count; i++) rep.casts.data.push({ type: 'cast', timestamp: 510_000 + i * 9000, ability: { guid: 13877, name: 'Blade Flurry' } });
  };
  const tips = async (count) => {
    const gql = async (q, v) => {
      const data = await patched('demoTop', flurry(count))(q, v);
      if (v?.code?.startsWith('demoYou')) { flurry(1)(data.reportData.report); data.reportData.report.fights[0].endTime += 200_000; }
      return data;
    };
    return (await service(gql).compare(pair)).tips.map((t) => t.title);
  };
  assert.ok(!(await tips(1)).includes('Use Blade Flurry more'));
  assert.ok((await tips(4)).includes('Use Blade Flurry more'));
});

test("buffs cast by other players are not blamed on uptime", async () => {
  const renew = (uptime) => (rep) => rep.buffs.data.auras.push({ guid: 10929, name: 'Renew', totalUptime: uptime });
  const gql = async (q, v) => patched('demoTop', renew(171_000))(q, v).then((d) => {
    if (v?.code?.startsWith('demoYou')) renew(1000)(d.reportData.report);
    return d;
  });
  assert.ok(!JSON.stringify((await service(gql).compare(pair)).tips).includes('Renew'));
});

test('healers get healing rankings', async () => {
  const gql = async (q, v) => {
    if (q.startsWith('query Classes')) return { gameData: { classes: [{ id: 8, name: 'Priest', slug: 'Priest' }] } };
    return JSON.parse(JSON.stringify(await demoGql(q, v)).replaceAll('Combat', 'Holy'));
  };
  assert.equal((await service(gql).getCharacter({ name: 'x', region: 'us' })).metric, 'hps');
});

test('boss casts are joined, stripped of filler and matched between kills', () => {
  const fight = { startTime: 1000, endTime: 101_000 };
  const npcs = [{ id: 1, name: 'Ancient', subType: 'Boss' }, { id: 2, name: 'Ancient', subType: 'NPC' }, { id: 3, name: 'Wolf', subType: 'NPC' }];
  const e = (at, name, type = 'cast', sourceID = 1) => ({ timestamp: 1000 + at * 1000, type, sourceID, ability: { name, guid: 5 } });
  const shots = Array.from({ length: 60 }, (_, i) => e(i, 'Shoot'));
  const boss = readBossCasts([...shots, e(10, 'Roots', 'begincast'), e(13, 'Roots'), e(20, 'Treants'), e(21, 'Treants', 'cast', 2), e(23, 'Bite', 'cast', 3), e(40, 'Roots', 'begincast'), e(60, 'Roots', 'begincast'), e(63, 'Roots')], npcs, fight);
  assert.deepEqual(boss.map((c) => [c.name, c.t, c.end]), [['Roots', 10, 13], ['Treants', 20, 21], ['Roots', 40, 40], ['Roots', 60, 63]]);

  const cast = (t, name) => ({ t, name });
  const you = { duration: 100_000, boss, timeline: [cast(11, 'Heal'), cast(30, 'Big'), cast(62, 'Heal')] };
  const top = { duration: 90_000, boss: boss.map((c) => ({ ...c, t: c.t - 5, end: c.end - 5 })), timeline: [cast(2, 'Big'), cast(6, 'Bolt'), cast(80, 'Big')] };
  const moments = bossMoments(you, top, mainAbilities(you, top));
  assert.deepEqual(moments[0], { names: ['Roots'], you: { t: 10, pressed: ['Heal'] }, top: { t: 5, pressed: ['Bolt'] } });
  assert.equal(moments.length, 4);
  assert.deepEqual(mainAbilities(you, top, 1).map((a) => a.name), ['Treants']);
  assert.deepEqual(timingGaps(you, top), [{ name: 'Big', you: [30], top: [2, 80], late: 28 }]);
});

test('adds show when they are up, without hidden helpers', () => {
  const fight = { startTime: 0, endTime: 100_000 };
  const npcs = [{ id: 1, name: 'Ancient', subType: 'Boss' }, { id: 2, name: 'Fungus', subType: 'NPC' }, { id: 3, name: 'Environment', subType: 'NPC' }, { id: 4, name: 'Guard', subType: 'NPC' }];
  const e = (at, sourceID, name = 'Spit') => ({ timestamp: at * 1000, type: 'cast', sourceID, ability: { name } });
  const guard = Array.from({ length: 30 }, (_, i) => e(i * 3, 4));
  const adds = readAdds([...guard, e(5, 1), e(20, 2), e(24, 2), e(25, 3), e(26, 2, '[DNT] Hidden'), e(60, 2)], npcs, fight);
  assert.deepEqual(adds, [{ t: 20, end: 24, name: 'Fungus', casts: 2 }, { t: 60, end: 60, name: 'Fungus', casts: 1 }]);
  assert.deepEqual(mainAdds({ adds }, { adds: [{ t: 1, end: 1, name: 'Wolf', casts: 9 }] }, 1), ['Wolf']);
});

test('talent names are cut out of the script and kept when a refresh fails', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  t.mock.method(console, 'warn', () => {});
  const node = { id: 7, row: 2, col: 1, requires: [{ id: 3, qty: 5 }], name: 'Rend } and "Tear"', icon: 'x', ranks: [1, 1], descriptions: { 1: 'one', 2: 'two' } };
  const script = `WH.setPageData("wow.talentCalcClassic.classicplus.data",${JSON.stringify({ talents: { 281: { 7: node } }, trees: { 281: { description: 'DruidFeralCombat' } } })});WH.other({"a":1});`;
  const expected = { 7: { name: 'Rend } and "Tear"', className: 'Druid', tree: 'Feral Combat', order: 1, row: 2, col: 1, max: 2, icon: 'x', text: 'two', needs: [3] } };
  assert.deepEqual(parseTalents(script), expected);
  let up = true;
  let calls = 0;
  const get = createTalentSource({ talentUrl: 'x' }, async () => { calls++; return reply(up ? 200 : 500, script); });
  await Promise.all([get(), get()]);
  assert.equal(calls, 1);
  up = false;
  t.mock.timers.tick(25 * 60 * 60 * 1000);
  assert.deepEqual(await get(), expected);
  await assert.rejects(createTalentSource({ talentUrl: 'x' }, async () => reply(500, ''))(), { code: 'NO_TALENTS' });
  assert.deepEqual((await service().compare(pair)).you.talents[1], { id: 2, rank: 3 });
});

test('the page scripts have no syntax errors', async () => {
  for (const file of ['app', 'direct', 'dom', 'timeline']) {
    const { status, stderr } = spawnSync(process.execPath, ['--check', fileURLToPath(new URL(`../public/${file}.js`, import.meta.url))], { encoding: 'utf8' });
    assert.equal(status, 0, stderr);
  }
});

test('debuffs count bosses only, merge overlaps and leave out personal ones', async () => {
  const fight = { startTime: 1000, endTime: 11_000, enemyNPCs: [{ id: 1 }, { id: 2 }, { id: 3 }] };
  const npcs = [{ id: 1, subType: 'Boss' }, { id: 2, subType: 'NPC' }, { id: 3, subType: 'Boss' }, { id: 4, subType: 'Boss' }];
  assert.deepEqual(bossIds(npcs, fight), [1, 3], 'no adds, and no bosses from other fights');
  const table = (...auras) => ({ data: { auras: auras.map(([name, ...bands]) => ({ name, bands: bands.map(([startTime, endTime]) => ({ startTime, endTime })) })) } });
  const debuffs = readDebuffs([
    table(['Faerie Fire', [1000, 5000]], ['Faerie Fire (Feral)', [3000, 6000], [8000, 9000]], ['Shadow Weaving', [1000, 11_000]]),
    table(['Faerie Fire', [1000, 2000]]), null], fight);
  assert.deepEqual(debuffs, [{ name: 'Faerie Fire', icon: null, uptime: 60 }]);
  const { debuffs: groups } = await service().compare(pair);
  assert.deepEqual(groups.map((g) => g.rows.map((r) => [r.name, r.you, r.top])),
    [[['Curse of the Elements', 0, 98], ['Sunder Armor', 71, 97], ['Faerie Fire', 90, 92]], [['Demoralizing Shout', 40, 70]]]);
});

test('raid buffs merge group versions, and windfury is timed from its extra attacks', async () => {
  const fight = { startTime: 1000, endTime: 101_000 };
  const hit = (s, sourceID = 9) => ({ timestamp: 1000 + s * 1000, sourceID });
  const steady = Array.from({ length: 10 }, (_, i) => hit(5 + i * 5, i ? 9 : 7));
  assert.deepEqual(readWindfury([...steady, hit(-5), hit(80, 7), hit(85)], fight, 7), { uptime: 55, attacks: 2 }, 'up for 0-50 and 80-85');
  assert.deepEqual(readWindfury([], fight, 7), { uptime: 0, attacks: 0 });
  const side = (buffs, attacks = 0) => ({ hasPullSnapshot: true, windfury: { uptime: 90, attacks },
    consumables: buffs.map(([name, uptime]) => ({ category: 'raid', name, uptime, atPull: true })) });
  const r = compareRaidBuffs(side([['Greater Blessing of Kings', 100], ['Prayer of Fortitude', 100], ['Battle Shout', 60]]), side([['Blessing of Kings', 100], ['Power Word: Fortitude', 98], ['Battle Shout', 99], ['Trueshot Aura', 100]]));
  assert.equal(r.windfury, null, 'no row for players it does nothing for');
  assert.deepEqual(r.both, ['Blessing of Kings', 'Fortitude']);
  assert.deepEqual(r.rows.map((b) => [b.name, b.you.uptime, b.top.uptime]), [['Trueshot Aura', 0, 100], ['Battle Shout', 60, 99]]);
  const { raidBuffs } = await service().compare(pair);
  assert.ok(raidBuffs.windfury.you.uptime < raidBuffs.windfury.top.uptime);
});

test('uses are counted by type with their times', async () => {
  const gql = patched('demoYou', (rep) => {
    rep.masterData.actors[0].subType = 'Priest';
    for (const [guid, name, at] of [[17531, 'Restore Mana', 30_000], [27869, 'Dark Rune', 90_000], [10058, 'Replenish Mana', 40_000], [18385, 'Replenish Mana', 40_000], [555, 'Restore Mana', 150_000]]) {
      rep.casts.data.push({ type: 'cast', timestamp: 500_000 + at, ability: { guid, name } });
    }
  });
  const { uses } = await service(gql).compare(pair);
  assert.deepEqual(uses.find((u) => u.label === 'Mana potions').you.sort((a, b) => a - b), [30, 70, 150]);
  assert.deepEqual(uses.find((u) => u.label === 'Mana gems').you, [40], 'one gem logs two spells');
  assert.deepEqual(uses.find((u) => u.label === 'Dark & demonic runes'), { label: 'Dark & demonic runes', always: true, you: [90], top: [] });
});

test('buffs from other players say who gave them and when', async () => {
  const r = await service().compare(pair);
  const item = r.consumables.find((c) => c.id === 'external').items[0];
  assert.equal(item.name, 'Power Infusion');
  assert.equal(item.you, null);
  assert.deepEqual([item.top.uses, item.top.times, item.top.from], [1, [21], ['Example Priest']]);
});

test('an Innervate the player gave to someone else is not counted as received', async () => {
  const gql = patched('demoTop', (rep) => rep.received.data.push({ type: 'applybuff', timestamp: 520_000, sourceID: 7, targetID: 9, ability: { guid: 29166, name: 'Innervate' } }));
  assert.ok(!(await service(gql).compare(pair)).top.received.some((x) => x.name === 'Innervate'));
});

test('an Innervate running at the pull is found in the snapshot', async () => {
  const gql = patched('demoTop', (rep) => { rep.info.data[0].auras = [...rep.info.data[0].auras, { source: 9, ability: 29166, name: 'Innervate' }]; });
  const r = await service(gql).compare(pair);
  assert.equal(r.top.received.find((x) => x.name === 'Innervate').t, 0);
  assert.ok(!r.tips.some((t) => /Innervate/.test(t.title)), 'rogues have no use for it');
  assert.ok(r.tips.length > 0);
});

test('gear lists the biggest gaps and ignores swapped ring slots', () => {
  const side = (gear) => ({ hasGear: true, gear: gear.map(([slot, id, itemLevel]) => ({ slot, id, itemLevel, name: `i${id}` })) });
  const g = compareGear(side([[0, 1, 60], [4, 2, 60], [10, 7, 60], [11, 8, 61]]), side([[0, 3, 71], [4, 2, 60], [10, 8, 61], [11, 9, 66]]));
  assert.deepEqual(g.biggest.map((s) => [s.label, s.levels]), [['Head', 11], ['Ring', 6]]);
  assert.equal(g.different, 2);
  assert.equal(compareGear({ hasGear: false }, side([])), null);
});

test('tooltips are read into stats, without set bonuses or situational effects', () => {
  const line = (t) => `<br><span class="q2">Equip: ${t}</span>`;
  const { stats, effect } = parseTooltip(`<table><tr><td><b>Helm</b><br><span><!--amr-->85 Armor</span><br><span><!--stat5-->+22 Intellect</span>`
    + `${line('Increases healing done by up to <span><!--rtg41-->31</span> and damage done by up to 10 for all magical spells and effects.')}`
    + `${line('Increases damage and healing done by magical spells and effects by up to 5.')}${line('Improves your chance to hit by 0.9%.')}${line('Improves your chance to get a critical strike by 1.5%.')}`
    + `${line('+48 Attack Power against Elementals.')}${line('+20 Attack Power.')}<br><span class="q2">Restores +<!--rtg43-->4 mana per 5 sec.</span>`
    + `<br><a href="/forever/item-set=1/x">Set</a><br>+99 Strength</td></tr></table>`);
  assert.deepEqual(stats, { armor: 85, intellect: 22, healing: 36, spellDamage: 15, hit: 0.9, crit: 1.5, attackPower: 20, mp5: 4 });
  assert.equal(effect, true, 'the situational line is flagged');
});

test('item stats are saved to disk and failures are left out', async (t) => {
  const cacheDir = await mkdtemp(`${tmpdir()}/items-`);
  t.after(() => rm(cacheDir, { recursive: true }));
  let calls = 0;
  const source = () => createItemSource({ itemUrl: 'x' }, async (url) => {
    calls++;
    return url.endsWith('/2') ? reply(500, '') : reply(200, { tooltip: '+7 Strength' });
  }, itemFiles(cacheDir));
  const first = await source()([1, 1, 2]);
  assert.deepEqual([...first], [[1, { stats: { strength: 7 }, effect: false }]]);
  await source()([1]);
  assert.equal(calls, 2);
});

test('gear is ranked by what the stats are worth to the spec', () => {
  const side = (gear) => ({ hasGear: true, gear: gear.map(([slot, id, itemLevel]) => ({ slot, id, itemLevel, name: `i${id}` })) });
  const item = (stats) => ({ stats, effect: false });
  const items = new Map([[1, item({ strength: 10 })], [2, item({ strength: 17, stamina: 3 })], [3, item({ strength: 5 })], [4, item({ spirit: 90 })]]);
  const you = side([[0, 1, 60], [4, 3, 60], [6, 9, 60]]);
  const top = side([[0, 2, 61], [4, 4, 90], [6, 1, 60]]);
  const g = compareGear(you, top, { items, weights: weightsFor('Warrior', 'Arms') });
  assert.deepEqual(g.biggest.map((s) => s.label), ['Head'], 'higher item level with useless stats is not an upgrade');
  assert.deepEqual(g.slots[0].diff.map((d) => [d.label, d.amount]), [['Strength', 7], ['Stamina', 3]]);
  assert.equal(g.slots[0].worth, 15);
  assert.equal(g.unread, 1, 'an unreadable item is not treated as zero stats');
});

test('a two-hander is weighed against both of your weapons', () => {
  const side = (gear) => ({ hasGear: true, gear: gear.map(([slot, id]) => ({ slot, id, itemLevel: 60, name: `i${id}` })) });
  const item = (strength, effect = false) => ({ stats: { strength }, effect });
  const items = new Map([[1, item(10)], [2, item(8)], [3, item(15)], [4, item(0, true)], [5, item(9)]]);
  const g = compareGear(side([[15, 1], [16, 2], [12, 4]]), side([[15, 3], [12, 5]]), { items, weights: weightsFor('Warrior', 'Arms') });
  assert.equal(g.slots.find((s) => s.label === 'Main hand').diff[0].amount, -3);
  assert.equal(g.unread, 0);
  assert.equal(g.totalDiff[0].amount, 6);
  assert.deepEqual(g.biggest, [], 'a trinket with an unscored effect is not called an upgrade');
});

test('taunts are left out of casts, timeline and advice', async () => {
  const gql = patched('demoTop', (rep) => {
    for (let i = 0; i < 12; i++) rep.casts.data.push({ type: 'cast', timestamp: rep.casts.data[0].timestamp + i * 5000, ability: { guid: 6795, name: 'Growl' } });
  });
  const [plain, taunted] = await Promise.all([service().compare(pair), service(gql).compare(pair)]);
  assert.deepEqual(taunted, plain);
});

test('a channel counts as one cast and procs count as none', async () => {
  const load = async (extra) => (await service(patched('demoYou', (rep) => {
    for (const [name, at] of extra) rep.casts.data.push({ type: 'cast', timestamp: 500_000 + at, ability: { guid: 9_000_001, name } });
  })).compare(pair)).you;
  const before = await load([]);
  const { castCounts, timeline } = await load([
    ['Arcane Missiles', 10_000], ['Arcane Missiles', 10_500], ['Arcane Missiles', 11_000], ['Missile Barrage', 11_000], ['Arcane Missiles', 20_000]]);
  assert.equal(before.castCounts['Arcane Missiles'], undefined);
  assert.equal(castCounts['Arcane Missiles'], 2);
  assert.equal(castCounts['Missile Barrage'], undefined);
  const [first] = timeline.filter((c) => c.name === 'Arcane Missiles');
  assert.deepEqual([first.t, first.end], [10, 11]);
});

test('gear stats include enchants and leave out what the spec cannot use', () => {
  assert.deepEqual(parseEnchant('Attack Power +10 and Armor +40'), { attackPower: 10, armor: 40 });
  assert.deepEqual(parseEnchant('Healing and Spell Damage +8'), { spellDamage: 8, healing: 8 });
  assert.deepEqual(parseEnchant('+6 Intellect and +5 Spirit'), { intellect: 6, spirit: 5 });
  assert.deepEqual(parseEnchant('Haste +1%'), { haste: 1 });
  assert.deepEqual(parseEnchant('Crusader'), {});
  const side = (id, enchant) => ({ hasGear: true, gear: [{ slot: 0, id, enchant, itemLevel: 60, name: `i${id}` }] });
  const items = new Map([[1, { stats: { spellDamage: 20, hit: 1, strength: 9 } }], [2, { stats: { spellDamage: 30, crit: 0.5, spellCrit: 1, meleeCrit: 1 } }]]);
  const { stats } = compareGear(side(1), side(2, '+16 Spell Power'), { items, weights: weightsFor('Mage', 'Fire') });
  const row = (key) => stats.find((s) => s.key === key);
  assert.deepEqual([row('spellDamage').you, row('spellDamage').top], [20, 46]);
  assert.deepEqual([row('hit').you, row('hit').top], [1, 0]);
  assert.equal(row('crit').top, 1.5);
  assert.equal(row('strength'), undefined);
});

test('timeline keeps cast order and pre-pull casts', async () => {
  const { top } = await service().compare(pair);
  assert.ok(top.timeline.some((c) => c.t === -4 && c.name === 'Thistle Tea' && c.item));
  assert.ok(top.timeline.filter((c) => c.t >= 0).length > 50);
});

test('missing snapshot is reported instead of claiming no consumables', async () => {
  const r = await service(patched('demoYou', (rep) => { rep.info = { data: [] }; })).compare(pair);
  assert.ok(!r.tips.some((t) => /flask|elixir|food/.test(t.title)));
  assert.match(r.notes.join(' '), /no buff snapshot/);
});

test('world buffs are shown but never recommended', async () => {
  const gql = patched('demoTop', (rep) => { rep.info.data[0] = { ...rep.info.data[0], auras: [...rep.info.data[0].auras, { ability: 22888, name: 'Rallying Cry of the Dragonslayer' }] }; });
  const r = await service(gql).compare(pair);
  assert.equal(r.consumables.find((c) => c.id === 'world').items.length, 1);
  assert.ok(!JSON.stringify(r.tips).includes('Rallying Cry'));
});

test('players are matched when the surname sits in the server field', async () => {
  const gql = patched('demoYou', (rep) => { rep.masterData.actors = [{ id: 7, name: 'Sample', server: 'Rogue-Normal-US', subType: 'Rogue' }]; });
  assert.equal((await service(gql).compare(pair)).you.name, 'Sample Rogue');
});

test('unreadable reference is told apart from an unreadable own log', async () => {
  const gone = (prefix) => service(patched(prefix, (rep) => { rep.fights = []; })).compare(pair);
  await assert.rejects(gone('demoTop'), { code: 'REFERENCE_UNAVAILABLE' });
  await assert.rejects(gone('demoYou'), { code: 'LOG_UNAVAILABLE' });
});

test('limiter resets every hour', () => {
  let time = 0;
  const allow = createLimiter(1, () => time);
  assert.deepEqual([allow('a'), allow('a'), allow('b')], [true, false, true]);
  time = 3_600_000;
  assert.equal(allow('a'), true);
});

test('visitors are limited separately, by the proxy header', async (t) => {
  const server = createApp(service(), { clientIpHeader: 'cf-connecting-ip', requestsPerHour: 1 }).listen(0);
  t.after(() => server.close());
  await new Promise((r) => server.once('listening', r));
  const get = async (ip, path = 'character?name=A&region=us') =>
    (await fetch(`http://localhost:${server.address().port}/api/${path}`, { headers: ip ? { 'cf-connecting-ip': ip } : {} })).status;
  assert.deepEqual([await get('1.1.1.1'), await get('1.1.1.1'), await get('2.2.2.2')], [200, 429, 200]);
  assert.equal(await get('1.1.1.1', 'config'), 200);
  assert.deepEqual([await get(), await get()], [200, 200]);
});

test('server validates input and serves the page', async (t) => {
  const server = createApp(service(), { demo: true }).listen(0);
  t.after(() => server.close());
  await new Promise((r) => server.once('listening', r));
  const base = `http://localhost:${server.address().port}`;
  assert.equal((await fetch(base)).status, 200);
  assert.equal((await fetch(`${base}/../.env`)).status, 404);
  assert.equal((await fetch(`${base}/api/character?name=&region=us`)).status, 400);
  assert.equal((await fetch(`${base}/api/character?name=A&region=mars`)).status, 400);
  assert.equal((await fetch(`${base}/api/character?name=A&region=us`)).status, 200);
});
