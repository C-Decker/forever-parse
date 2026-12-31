import { clock, el, fold, icon } from './dom.js';
import { timelineSection } from './timeline.js';

const $ = (selector) => document.querySelector(selector);
const form = $('#search');
const WANTED = 3;
const state = { mode: 'rank', character: null, metric: null, encounter: null, request: 0 };

let direct = null; // Looks up logs from this browser. Not used with sample data.

async function api(path, params) {
  if (direct && !['config', 'talents'].includes(path)) return direct(path, params);
  const clean = Object.entries(params).filter(([, v]) => v != null && v !== '');
  let res;
  try {
    res = await fetch(`/api/${path}?${new URLSearchParams(clean)}`);
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body.error.message), { code: body.error.code });
  return body;
}

function status(message, isError = false) {
  $('#status').textContent = message;
  $('#status').classList.toggle('error', isError);
}

// Runs one step at a time: a newer click makes older answers irrelevant.
async function step(message, work) {
  const id = ++state.request;
  const current = () => id === state.request;
  status(message);
  try {
    await work(current);
    if (current()) status('');
  } catch (err) {
    if (current()) status(err.message, true);
  }
}

const day = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const number = (n) => Math.round(n).toLocaleString();

function percent(value) {
  if (value == null) return el('span', { class: 'pct none' }, '–');
  const tier = value >= 99 ? 'pink' : value >= 95 ? 'orange' : value >= 75 ? 'purple' : value >= 50 ? 'blue' : value >= 25 ? 'green' : 'grey';
  return el('span', { class: `pct ${tier}` }, String(Math.floor(value)));
}

function search(metric) {
  const query = Object.fromEntries(new FormData(form));
  const address = `?${new URLSearchParams(query)}`;
  // The Back button returns to the home screen or the character before this one.
  if (address !== location.search) history.pushState(null, '', address);
  document.body.classList.remove('home');
  return step('Looking up your logs…', async (current) => {
    $('#character').hidden = true;
    $('#comparison').hidden = true;
    const data = await api('character', { ...query, metric });
    if (!current()) return;
    state.character = data.character;
    state.metric = data.metric;
    state.encounter = null;
    renderCharacter(data);
  });
}

function renderCharacter({ character, metric, zones }) {
  const unit = metric.toUpperCase();
  const toggle = ['dps', 'hps'].map((m) => el('button', {
    type: 'button', 'aria-pressed': String(m === metric), onclick: () => m !== metric && search(m),
  }, m === 'dps' ? 'Damage' : 'Healing'));

  $('#character').replaceChildren(
    el('div', { class: 'title' },
      el('div', {},
        el('h2', {}, character.name),
        el('p', { class: 'muted' }, [character.class, character.region.toUpperCase(), character.ruleset].filter(Boolean).join(' · '), ' · ',
          el('a', { href: character.url, target: '_blank', rel: 'noopener' }, 'Warcraft Logs page'))),
      el('div', { class: 'toggle', role: 'group', 'aria-label': 'Ranking type' }, toggle)),
    el('h3', {}, 'Pick a fight to compare'),
    ...zones.filter((z) => z.bosses.length).map((zone) => el('div', { class: 'zone' },
      el('h4', {}, zone.name),
      el('div', { class: 'bosses' }, zone.bosses.map((b) => el('button', {
        type: 'button', class: 'boss', disabled: !b.kills, 'data-encounter': b.id, onclick: () => openEncounter(b.id),
      },
        el('span', {}, el('strong', {}, b.name), el('small', {}, b.kills ? `${b.kills} kill${b.kills === 1 ? '' : 's'} · best ${number(b.bestAmount)} ${unit}` : 'No ranked kills')),
        percent(b.kills ? b.best : null)))))),
    ...(zones.some((z) => z.bosses.length) ? [] : [el('p', { class: 'muted' }, 'No raid rankings yet for this character.')]),
  );
  $('#character').hidden = false;
}

function openEncounter(encounter, kill) {
  document.querySelectorAll('.boss').forEach((b) => b.classList.toggle('active', Number(b.dataset.encounter) === encounter));
  return step('Finding similar kills and reading the logs…', async (current) => {
    const data = await api('encounter', {
      character: state.character.id, encounter, metric: state.metric, code: kill?.code, fight: kill?.fightId,
    });
    if (!current()) return;
    state.encounter = data;
    if (!data.picks.rank.groups.length) {
      throw new Error(data.othersRanked ? `This is the best ${data.spec} ${data.class} parse on this boss, so there is nobody better to compare with.`
        : `Nobody else has a ranked ${data.spec} ${data.class} parse on this boss yet.`);
    }
    await loadComparison(data.picks[state.mode].groups, current);
  });
}

const refKey = (r) => `${r.code}|${r.fightId}|${r.name}`;

// Takes one parse from each group: the first whose log can be read.
async function loadComparison(groups, current, mode = state.mode) {
  const { selected } = state.encounter;
  const load = (top) => api('compare', {
    youCode: selected.code, youFight: selected.fightId, youName: selected.name,
    topCode: top.code, topFight: top.fightId, topName: top.name, metric: state.metric,
  }).then((result) => ({ ...result, ref: top }), (err) => {
    if (err.code !== 'REFERENCE_UNAVAILABLE') throw err;
    return null; // Private or archived, so a spare takes its place.
  });
  const results = (await Promise.all(groups.map(async (group) => {
    for (const candidate of group) {
      const result = await load(candidate);
      if (result || !current()) return result;
    }
    return null;
  }))).filter(Boolean);
  if (!current()) return;
  if (!results.length) throw new Error('None of those logs can be read. They may be private or archived.');
  state.mode = mode;
  state.results = results;
  renderComparison(0);
}

const MODES = { rank: ['By rank', 'One parse from rank 1 to 5 and one from rank 20 to 30, within 30 seconds of your kill time.'],
  speed: ['Same kill time', 'Speed for speed: the best parses within 10 seconds of your kill time.'] };

function modeTabs() {
  const { picks, spec, class: cls, selected } = state.encounter;
  const { similar, stretched } = picks[state.mode];
  const time = clock(selected.duration);
  const note = !similar ? `No better ${spec} ${cls} parse in the top 500 has a kill time within ${state.mode === 'rank' ? 30 : 10} seconds of yours (${time}). These are the closest kill times.`
    : stretched ? `Not everyone at those ranks killed it within 30 seconds of your time (${time}), so the nearest ranks that did are used.` : null;
  return [
    el('div', { class: 'tabs', role: 'group', 'aria-label': 'How to pick who to compare with' }, Object.entries(MODES).map(([mode, [label]]) => el('button', {
      type: 'button', 'aria-pressed': String(mode === state.mode),
      onclick: () => mode !== state.mode && step('Reading those logs…', (current) => loadComparison(picks[mode].groups, current, mode)),
    }, label))),
    el('p', { class: 'muted' }, MODES[state.mode][1], ' Only parses better than yours.'),
    note && el('p', { class: 'notice' }, note),
  ];
}

function pickers() {
  const { kills, selected } = state.encounter;
  const references = state.encounter.picks[state.mode].groups.flat().sort((a, b) => a.rank - b.rank);
  const used = new Set(state.results.map((r) => refKey(r.ref)));
  const boxes = references.map((r) => el('label', { class: 'choice' },
    el('input', { type: 'checkbox', value: refKey(r), checked: used.has(refKey(r)), onchange: update }),
    `#${r.rank} ${r.name}, ${number(r.amount)}, ${clock(r.duration)}`));
  const compare = el('button', { type: 'button', onclick: () => {
    const picked = references.filter((r) => boxes.some((b) => b.firstChild.checked && b.firstChild.value === refKey(r)));
    step('Reading those logs…', (current) => loadComparison(picked.map((r) => [r]), current));
  } }, 'Compare these');
  function update() {
    const count = boxes.filter((b) => b.firstChild.checked).length;
    for (const b of boxes) b.firstChild.disabled = !b.firstChild.checked && count >= WANTED;
    compare.disabled = count === 0;
  }
  update();
  return el('div', { class: 'pickers' },
    el('label', {}, 'Your kill', el('select', { onchange: (e) => openEncounter(state.encounter.encounter.id, kills[e.target.value]) },
      kills.map((k, i) => el('option', { value: i, selected: k.code === selected.code && k.fightId === selected.fightId },
        `${i === 0 ? 'Latest: ' : ''}${day(k.date)}, ${k.spec}, ${number(k.amount)}${k.percent == null ? '' : ` (${Math.floor(k.percent)})`}, ${clock(k.duration)}`)))),
    references.length > 1 && el('details', {}, el('summary', {}, 'Choose other parses (up to 3)'), boxes, compare));
}

// You next to every compared parse, for the numbers that matter most.
function overview() {
  const sides = [state.results[0].you, ...state.results.map((r) => r.top)];
  const unit = state.metric.toUpperCase();
  const total = (side, label) => side.uses.find((u) => u.label === label)?.times.length ?? 0;
  const names = (side, category) => side.consumables.filter((c) => c.category === category).map((c) => c.name).join(', ') || (side.hasPullSnapshot ? 'None' : 'Not in log');
  const mana = sides[0].uses.some((u) => u.always);
  const row = (label, read) => el('tr', {}, el('th', { scope: 'row' }, label), sides.map((s) => el('td', {}, read(s))));
  return el('div', { class: 'scroll' }, el('table', { class: 'overview' },
    el('thead', {}, el('tr', {}, el('th', {}, ''), sides.map((s, i) => el('th', { scope: 'col' }, i ? s.name : 'You')))),
    el('tbody', {},
      row(unit, (s) => number(s.perSecond)), row('Kill time', (s) => clock(s.duration)),
      row('Item level', (s) => String(s.itemLevel ?? 'Unknown')), row('Casts per minute', (s) => String(s.castsPerMinute)),
      row('Pauses of 5s or more', (s) => `${s.pauses.count} (${s.pauses.seconds}s)`), row('Deaths', (s) => String(s.deaths)),
      state.metric === 'hps' && row('Overhealing', (s) => `${s.overhealPercent}%`),
      row('Flask', (s) => names(s, 'flask')),
      mana && row('Mana potions', (s) => String(total(s, 'Mana potions'))),
      mana && row('Dark & demonic runes', (s) => String(total(s, 'Dark & demonic runes'))),
      mana && row('Innervates received', (s) => String(s.received.filter((r) => r.name === 'Innervate').length)))));
}

const SVG = 'http://www.w3.org/2000/svg';

// Lines from each talent to the one it unlocks, in units of one grid cell.
function talentLines(list) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 4 7');
  svg.setAttribute('aria-hidden', 'true');
  for (const to of list) {
    for (const from of list.filter((t) => to.needs.includes(t.id))) {
      const line = document.createElementNS(SVG, 'path');
      line.setAttribute('d', `M${from.col + 0.5} ${from.row + 0.5}H${to.col + 0.5}V${to.row + 0.5}`);
      if (to.rank) line.setAttribute('class', 'on');
      svg.append(line);
    }
  }
  return svg;
}

// One player's three trees, laid out like the talent screen in the game.
function talentTrees(talents, mine, other, show) {
  const list = talents.map((t) => ({ ...t, rank: mine.get(t.id) ?? 0 }));
  return el('div', { class: 'trees' }, [...new Set(list.map((t) => t.order))].sort((a, b) => a - b).map((order) => {
    const tree = list.filter((t) => t.order === order);
    return el('div', {}, el('h4', {}, `${tree[0].tree} `, el('b', {}, tree.reduce((sum, t) => sum + t.rank, 0))),
      el('div', { class: 'tree' }, talentLines(tree), tree.sort((a, b) => a.row - b.row || a.col - b.col).map((t) => {
        const button = el('button', {
          type: 'button', title: t.name, 'aria-label': `${t.name} ${t.rank}/${t.max}`,
          class: `${t.rank ? 'on' : ''}${other && t.rank !== (other.get(t.id) ?? 0) ? ' differs' : ''}`,
          onclick: () => show(t),
        }, icon(t.icon, 'medium'), el('span', {}, t.rank ? `${t.rank}/${t.max}` : ''));
        button.style.gridArea = `${t.row + 1} / ${t.col + 1}`; // The security policy blocks style attributes.
        return button;
      })));
  }));
}

// Your talents beside those of the player picked with the buttons.
function talentCompare(names, index) {
  const { you } = state.results[0];
  const { top } = state.results[index];
  const sides = [you, top];
  const ranks = sides.map((s) => (s.talents.length ? new Map(s.talents.map((t) => [t.id, t.rank])) : null));
  const first = sides.flatMap((s) => s.talents).find((t) => names[t.id]);
  const talents = Object.entries(names).map(([id, t]) => ({ id: Number(id), ...t }))
    .filter((t) => first && t.className === names[first.id].className);
  const rank = (t, side) => (ranks[side] ? `${ranks[side].get(t.id) ?? 0}/${t.max}` : 'not in log');
  const describe = (t) => [el('b', {}, t.name), ` You ${rank(t, 0)}, ${top.name} ${rank(t, 1)}`,
    t.text && el('small', {}, t.max > 1 ? `At ${t.max}/${t.max}: ${t.text}` : t.text)];
  const picked = el('p', { class: 'picked', 'aria-live': 'polite' }, 'Click a talent to see what it does.');
  const show = (t) => picked.replaceChildren(...describe(t).filter(Boolean));
  const different = ranks[0] && ranks[1] ? talents.filter((t) => (ranks[0].get(t.id) ?? 0) !== (ranks[1].get(t.id) ?? 0)) : null;
  return el('div', {},
    el('div', { class: 'tabs', role: 'group', 'aria-label': 'Player to compare talents with' }, state.results.map((r, i) => el('button', {
      type: 'button', 'aria-pressed': String(i === index),
      onclick: (e) => e.target.closest('.talent-body').replaceChildren(talentCompare(names, i)),
    }, r.top.name))),
    el('div', { class: 'both' }, sides.map((s, i) => el('div', {}, el('h4', {}, i ? `${s.name}'s talents` : 'Your talents'),
      ranks[i] ? talentTrees(talents, ranks[i], ranks[1 - i], show) : el('p', { class: 'muted' }, 'This log has no talents for this kill.')))),
    picked,
    different && (different.length
      ? [el('h4', {}, 'Different, outlined in orange'), el('ul', { class: 'different' }, different.map((t) => el('li', {}, describe(t))))]
      : el('p', {}, `You and ${top.name} have the same talents.`)));
}

function talentSection(index) {
  const body = el('div', { class: 'talent-body' });
  if (state.talents) body.append(talentCompare(state.talents, index));
  else {
    body.append(el('p', { class: 'muted' }, 'Loading talents…'));
    api('talents', {}).then((names) => {
      state.talents = names;
      body.replaceChildren(talentCompare(names, index));
    }).catch((err) => body.replaceChildren(el('p', { class: 'miss' }, err.message)));
  }
  return [el('h3', {}, 'Talents'), body];
}

const at = (seconds) => (seconds < 0 ? 'before pull' : clock(seconds * 1000));

function useCell(times) {
  return el('td', { class: times.length ? 'has' : 'miss' }, String(times.length), times.length > 0 && el('small', {}, times.map(at).join(', ')));
}

const signed = (n) => (n > 0 ? `+${n.toLocaleString()}` : n < 0 ? `−${(-n).toLocaleString()}` : '0');
const statList = (diff) => diff.map((d) => `${signed(d.amount)}${d.percent ? '%' : ''} ${d.label}`).join(', ');

// One line per player: what their gear has more of, then what yours has more of.
function statLine(result) {
  const parts = (sign) => result.gear.stats
    .map((s) => ({ ...s, gap: Number((s.top - s.you).toFixed(1)) }))
    .filter((s) => s.gap * sign > 0 && s.key !== 'armor')
    .sort((a, b) => b.matters - a.matters)
    .map((s) => `${Math.abs(s.gap).toLocaleString()}${s.percent ? '%' : ''} more ${s.label}`);
  const [theirs, yours] = [parts(1), parts(-1)];
  return el('li', {}, el('strong', {}, `${result.top.name}: `), theirs.length ? theirs.join(', ') : 'nothing more than you', '.',
    yours.length > 0 && el('small', {}, `You have ${yours.join(', ')}.`));
}

function gearStats() {
  const results = state.results.filter((r) => r.gear);
  const rows = results[0].gear.stats.map((s) => ({ ...s, tops: results.map((r) => r.gear.stats.find((x) => x.key === s.key).top) }))
    .filter((s) => s.you || s.tops.some(Boolean));
  const cell = (s, n) => {
    const gap = Number((n - s.you).toFixed(1));
    return el('td', {}, `${n.toLocaleString()}${s.percent ? '%' : ''}`, gap !== 0 && el('small', { class: gap > 0 ? 'more' : null }, `${signed(gap)}${s.percent ? '%' : ''}`));
  };
  const missing = results.reduce((sum, r, i) => sum + r.gear.statsUnread[1] + (i ? 0 : r.gear.statsUnread[0]), 0);
  return [
    el('h4', {}, 'Stats on the gear'),
    el('ul', { class: 'statlines' }, results.map(statLine)),
    el('div', { class: 'scroll' }, el('table', { class: 'overview' },
      el('thead', {}, el('tr', {}, ['Stat', 'You', ...results.map((r) => r.top.name)].map((h) => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, rows.map((s) => el('tr', {}, el('th', { scope: 'row' }, s.label[0].toUpperCase() + s.label.slice(1)),
        el('td', {}, `${s.you.toLocaleString()}${s.percent ? '%' : ''}`), s.tops.map((n) => cell(s, n))))))),
    el('p', { class: 'fine' }, 'Items and their enchants only. Buffs, talents, set bonuses and special effects are not included.',
      missing > 0 && ` Wowhead has no stats for ${missing} item${missing === 1 ? '' : 's'}, so some totals are low.`),
  ];
}

function gearSection(gear, you, top) {
  const title = el('h3', {}, 'Gear');
  if (!gear) return [title, el('p', { class: 'muted' }, "One of these logs has no gear data, so gear can't be compared.")];
  const { weights } = gear;
  const link = (g) => el('a', { href: `https://www.wowhead.com/forever/item=${g.id}`, target: '_blank', rel: 'noopener' }, g.name);
  const about = (g) => el('small', {}, `Item level ${g.itemLevel}${g.enchant ? ` · ${g.enchant}` : g.enchanted ? ' · Enchanted' : ''}`);
  const theirs = (s) => {
    if (!s.top) return el('td', {}, 'Empty', s.merged && el('small', {}, 'Counted with the main hand'));
    if (s.same) return el('td', { class: 'muted' }, 'Same item', s.you.enchant !== s.top.enchant && about(s.top));
    return el('td', {}, link(s.top), about(s.top),
      el('span', { class: 'diff' }, s.diff ? (s.diff.length ? `${statList(s.diff)} compared with ${s.withOffHand ? 'yours, both hands together' : 'yours'}` : 'Same stats as yours') : s.merged ? 'Counted with the main hand' : 'Stats not available'),
      s.worth !== null && s.worth !== 0 && el('small', {}, `Worth ${signed(s.worth)} ${weights.unit} to you`),
      (s.effect || s.yourEffect) && el('small', {}, `${s.effect && s.yourEffect ? 'Both items have' : s.effect ? 'It has' : 'Your item has'} a special effect that is not counted`));
  };
  const table = (...rows) => el('div', { class: 'scroll' }, el('table', { class: 'compare gear' }, rows));
  const head = (...names) => el('thead', {}, el('tr', {}, names.map((n) => el('th', { scope: 'col' }, n))));
  return [title,
    ...gearStats(),
    gear.totalWorth !== null && gear.totalWorth !== 0 && el('p', {}, gear.totalWorth > 0
      ? `All together, ${top.name}'s items are worth about ${signed(gear.totalWorth)} ${weights.unit}, or roughly ${signed(weights.estimate)} ${weights.gain} in simulations, for your spec.`
      : `For your spec, your own stats are better, by about ${-gear.totalWorth} ${weights.unit}. Gear stats are not what separates you.`),
    gear.biggest.length > 0 && el('div', {}, el('h4', {}, 'Biggest differences'), el('ol', { class: 'upgrades' }, gear.biggest.map((s) => el('li', {},
      el('strong', {}, s.top.name), ` (${s.label.toLowerCase()}): `,
      s.diff ? `${statList(s.diff)} compared with your ${s.replaces.join(' and ') || 'empty slot'}` : `${s.levels} item levels higher than your ${s.you.name}`)))),
    fold('Every item', table(head('Slot', 'You', top.name), el('tbody', {}, gear.slots.map((s) => el('tr', {},
      el('th', { scope: 'row' }, s.label), el('td', {}, s.you ? [link(s.you), about(s.you)] : 'Empty'), theirs(s)))))),
    el('p', { class: 'fine' },
      gear.unread > 0 && `${gear.unread} slot${gear.unread === 1 ? ' is' : 's are'} left out of the totals because Wowhead has no stats for an item. `,
      weights
        ? ['Ranked with ', el('a', { href: 'https://swingtimer.com/wow-forever/stat-weights/', target: '_blank', rel: 'noopener' }, 'Swing Timer\'s stat weights'), ` for ${weights.build}. Enchants, weapon damage, set bonuses and special effects are not counted, and hit is worth more than shown if you are below the hit cap. `]
        : 'There are no stat weights for this spec, so items are ranked by item level. ',
      'Item stats come from Wowhead.'),
    gear.attributes.length > 0 && fold('Total stats at the pull, with buffs, food and elixirs', table(head('Stat', 'You', top.name, 'They have'), el('tbody', {}, gear.attributes.map((a) => el('tr', {},
      el('th', { scope: 'row' }, a.label), el('td', {}, number(a.you)), el('td', {}, number(a.top)), el('td', {}, signed(a.top - a.you))))))),
  ].filter(Boolean);
}

function buffCell(side, entry, category) {
  if (!entry) {
    // Potions come from casts and weapon oils from gear. Everything else needs the snapshot taken at the pull.
    const known = category === 'potion' || (category === 'weapon' ? side.hasGear : side.hasPullSnapshot);
    if (!known) return el('td', { class: 'muted' }, 'Not in log');
    return el('td', { class: 'miss' }, { world: 'Missing', external: 'None' }[category] ?? 'Not used');
  }
  if (entry.uses) {
    return el('td', { class: 'has' }, `${entry.uses}×`,
      el('small', {}, entry.times.map(at).join(', '), entry.from.length ? ` from ${entry.from.join(', ')}` : ''));
  }
  if (entry.uptime) return el('td', { class: 'has' }, `${entry.uptime}% uptime`);
  return el('td', { class: 'has' }, category === 'weapon' ? 'Applied' : 'Active at pull');
}

// Buffs from the raid. Ones both players had all fight only get a mention, so the differences stand out.
function raidBuffSection({ windfury, rows, both }, top) {
  const behind = (mine, theirs) => theirs - mine >= 10; // Orange only marks what you are missing.
  const cell = (b, other) => el('td', { class: b.unknown ? 'muted' : behind(b.uptime, other.uptime) ? 'miss' : 'has' },
    b.unknown ? 'Not in log' : b.uptime ? `${b.uptime}%` : b.atPull ? 'Active at pull' : 'None');
  const fury = (side, other, who) => el('td', { class: behind(side.uptime, other.uptime) ? 'miss' : 'has' }, side.uptime ? `About ${side.uptime}%` : 'None',
    el('small', {}, `${side.attacks} extra attack${side.attacks === 1 ? '' : 's'} for ${who}`));
  return [
    el('h3', {}, 'Raid buffs on you'),
    (windfury || rows.length > 0) && el('div', { class: 'scroll' }, el('table', { class: 'compare debuffs' },
      el('thead', {}, el('tr', {}, ['Buff', 'You', top.name].map((h) => el('th', { scope: 'col' }, h)))),
      el('tbody', {},
        windfury && el('tr', {}, el('th', { scope: 'row' }, icon('spell_nature_windfury.jpg'), 'Windfury Totem', el('small', {}, 'Worked out from the extra attacks it gave the raid')),
          fury(windfury.you, windfury.top, 'you'), fury(windfury.top, windfury.top, 'them')),
        rows.map((b) => el('tr', {}, el('th', { scope: 'row' }, icon(b.icon), b.name), cell(b.you, b.top), cell(b.top, b.top)))))),
    both.length > 0 && el('p', { class: 'both-had' }, `You both had these all fight: ${both.join(', ')}.`),
    !windfury && !rows.length && !both.length && el('p', { class: 'muted' }, 'None found in either log.'),
  ];
}

// How long each raid kept its debuffs on the boss.
function debuffSection(groups, top) {
  if (!groups.length) return [el('h3', {}, 'Debuffs on the boss'), el('p', { class: 'muted' }, 'None found in either log.')];
  const cell = (n, other) => el('td', { class: other - n >= 10 ? 'miss' : 'has' }, n ? `${n}%` : 'None');
  const table = (list) => el('div', { class: 'scroll' }, el('table', { class: 'compare debuffs' },
    el('thead', {}, el('tr', {}, ['Debuff', 'Your raid', `${top.name}'s raid`].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, list.flatMap((g) => [
      el('tr', { class: 'group' }, el('th', { colspan: 3, scope: 'colgroup' }, g.label)),
      ...g.rows.map((d) => el('tr', {}, el('th', { scope: 'row' }, icon(d.icon), d.name, el('small', {}, d.effect)), cell(d.you, d.top), cell(d.top, 0))),
    ]))));
  const main = groups.filter((g) => g.id === 'damage');
  const rest = groups.filter((g) => g.id !== 'damage');
  return [
    el('h3', {}, 'Debuffs on the boss'),
    el('p', { class: 'muted' }, `How much of the fight each raid had them up. Adds are not counted.${top.bosses > 1 ? ' This fight has several bosses, so this is the one that had it longest.' : ''}`),
    main.length > 0 && table(main),
    rest.length > 0 && fold('Debuffs for mana, healing and weaker boss hits', table(rest)),
  ];
}

// Jumps to the parts of the comparison, and marks the one being read.
function partMenu(parts) {
  const go = (node) => node.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  const buttons = parts.map((p) => el('button', { type: 'button', onclick: () => go(p.node) }, p.name));
  const menu = el('nav', { class: 'menu', 'aria-label': 'Parts of this comparison' },
    el('button', { type: 'button', class: 'back', onclick: () => go($('#character')) }, 'Pick another boss'), buttons);
  let marked = null;
  const mark = () => {
    if (!menu.isConnected) return removeEventListener('scroll', mark);
    const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
    const passed = parts.filter((p) => p.node.getBoundingClientRect().top < innerHeight * 0.35).length - 1;
    const now = atEnd ? parts.length - 1 : Math.max(0, passed);
    if (now === marked) return;
    marked = now;
    buttons.forEach((b, i) => (i === now ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current')));
    // On a phone the menu is a row that scrolls sideways. Move only the row, never the page.
    menu.scrollTo({ left: buttons[now].offsetLeft - 60 });
  };
  addEventListener('scroll', mark, { passive: true });
  requestAnimationFrame(mark);
  return menu;
}

function renderComparison(index) {
  const result = state.results[index];
  const { you, top, metric } = result;
  const unit = metric.toUpperCase();
  const { encounter, spec, class: cls, selected } = state.encounter;
  const agree = (title) => state.results.filter((x) => x.tips.some((t) => t.title === title)).length;
  const heads = (first) => el('thead', {}, el('tr', {}, [first, 'You', top.name].map((h) => el('th', { scope: 'col' }, h))));
  const row = (label, a, b) => el('tr', {}, el('th', { scope: 'row' }, label), el('td', {}, a), el('td', {}, b));

  const buffRows = result.consumables.flatMap(({ id, label, items }) => {
    if (id === 'world' && !items.length) return [];
    return [
      el('tr', { class: 'group' }, el('th', { colspan: 3, scope: 'colgroup' }, label)),
      ...(items.length
        ? items.map((i) => el('tr', {}, el('th', { scope: 'row' }, i.name), buffCell(you, i.you, id), buffCell(top, i.top, id)))
        : [el('tr', {}, el('td', { colspan: 3, class: 'muted' }, 'None found in either log'))]),
    ];
  });

  const names = [...new Set([...top.abilities.slice(0, 10), ...you.abilities.slice(0, 10)].filter((a) => a.perSecond >= 1).map((a) => a.name))];
  const ability = (side, name) => {
    const a = side.abilities.find((x) => x.name === name);
    return a ? el('td', {}, `${number(a.perSecond)} ${unit}`, el('small', {}, `${a.casts ? `${a.castsPerMinute} casts/min · ` : ''}${a.critPercent}% crit`)) : el('td', { class: 'muted' }, '–');
  };

  const byAbility = fold(metric === 'hps' ? 'Healing by ability' : 'Damage by ability',
    el('div', { class: 'scroll' }, el('table', { class: 'compare' }, heads('Ability'),
      el('tbody', {}, names.map((n) => el('tr', {}, el('th', { scope: 'row' }, n), ability(you, n), ability(top, n)))))));

  const parts = [
    ['Overview', [
    el('div', { class: 'title' }, el('div', {},
      el('h2', {}, encounter.name), el('p', { class: 'muted' }, `${spec} ${cls} · `,
        el('a', { href: you.url, target: '_blank', rel: 'noopener' }, 'Your log'), ' · ',
        el('a', { href: top.url, target: '_blank', rel: 'noopener' }, `${top.name}'s log`))),
      el('div', { class: 'parse' }, 'Your parse ', percent(selected.percent))),
    ...modeTabs(),
    pickers(),
    overview(),
    state.results.length > 1 && el('div', { class: 'tabs', role: 'group', 'aria-label': 'Parse to compare in detail' },
      state.results.map((x, i) => el('button', { type: 'button', 'aria-pressed': String(i === index), onclick: () => renderComparison(i) }, `vs #${x.ref.rank} ${x.top.name}`))),
    ]],
    ['Talents', talentSection(index)],
    ['Cast timeline', timelineSection(you, top, result.timing, byAbility)],
    ['What to improve', [
    el('div', { class: 'advice' },
      el('h3', {}, 'What to improve'),
      el('p', { class: 'summary' }, result.summary),
      el('ol', {}, result.tips.map((t) => el('li', {}, el('span', { class: 'area' }, t.area), el('strong', {}, t.title), el('p', {}, t.detail,
        state.results.length > 1 && el('small', {}, `Applies to ${agree(t.title)} of ${state.results.length} parses`))))),
      result.notes.length > 0 && el('ul', { class: 'notes' }, result.notes.map((n) => el('li', {}, n)))),
    ]],
    ['Buffs and consumables', [
    el('h3', {}, 'Buffs and consumables'),
    result.uses.length > 0 && el('div', { class: 'scroll' }, el('table', { class: 'compare' }, heads('Times used'),
      el('tbody', {}, result.uses.map((u) => el('tr', {}, el('th', { scope: 'row' }, u.label), useCell(u.you), useCell(u.top)))))),
    fold('Every buff and item', el('div', { class: 'scroll' }, el('table', { class: 'compare' }, heads('Buff or item'), el('tbody', {}, buffRows)))),
    ...raidBuffSection(result.raidBuffs, top),
    ...debuffSection(result.debuffs, top),
    ]],
    ['Gear', gearSection(result.gear, you, top)],
  ].map(([name, content]) => ({ name, node: el('div', { class: 'part' }, content) }));
  $('#comparison').replaceChildren(partMenu(parts), el('div', { class: 'parts' }, parts.map((p) => p.node)));
  const first = $('#comparison').hidden || state.shown !== state.results;
  state.shown = state.results;
  $('#comparison').hidden = false;
  if (first) $('#comparison').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

form.addEventListener('submit', (e) => { e.preventDefault(); search(); });
addEventListener('popstate', () => location.reload());

await step('', async () => {
  const config = await api('config', {});
  if (config.direct) direct = (await import('./direct.js')).createDirectApi(config.direct);
  $('#demo').hidden = !config.demo;
  form.region.append(...config.regions.map((r) => el('option', { value: r }, r.toUpperCase())));
  form.ruleset.append(...config.rulesets.map((r) => el('option', { value: r }, r.split('-').map((w) => (w === 'pvp' ? 'PvP' : w[0].toUpperCase() + w.slice(1))).join(' '))));
  const labels = { us: 'US', eu: 'Europe', kr: 'Korea', tw: 'Taiwan', cn: 'China' };
  for (const o of form.region.options) o.textContent = labels[o.value] ?? o.textContent;
  const saved = new URLSearchParams(location.search);
  for (const key of ['name', 'region', 'ruleset']) if (saved.get(key)) form[key].value = saved.get(key);
  if (!form.region.value) form.region.selectedIndex = 0;
  if (config.demo && !form.elements.name.value) form.elements.name.value = 'Sample Rogue';
});
if (new URLSearchParams(location.search).get('name')) search();
