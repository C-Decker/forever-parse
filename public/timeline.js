// Both players' casts on one time axis, plus the same casts as a table in 10-second steps.
import { clock, el, fold } from './dom.js';

const LANE = 24;
const HEAD = 26;
const MOST = { cooldowns: 8, main: 7 };
const AXIS = 24;
const STEP = 10;
const RANGES = [['First 30 seconds', 30], ['First minute', 60], ['First 2 minutes', 120], ['Full fight', Infinity]];

function svg(tag, attrs, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

function grouped(casts) {
  const counts = new Map();
  for (const c of casts) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(', ');
}

// Spell icons come from Wowhead. A missing one just leaves the name.
function icon(file) {
  if (!file) return null;
  const name = encodeURIComponent(file.replace(/\.jpg$/, '').toLowerCase());
  const img = el('img', { src: `https://wow.zamimg.com/images/wow/icons/small/${name}.jpg`, alt: '', width: 16, height: 16 });
  img.addEventListener('error', () => img.remove());
  return img;
}

// Each lane holds [start, end] marks for both kills.
function lanesFor(you, top, end, { boss, adds }) {
  const marks = (list) => list.filter((c) => c.t >= 0 && c.t <= end).map((c) => [c.t, Math.min(c.end ?? c.t, end)]);
  const lane = (name, file, mine, theirs) => ({ name, icon: file, you: marks(mine), top: marks(theirs) });
  const groups = [];
  const add = (title, lanes) => {
    const used = lanes.filter((l) => l.you.length || l.top.length);
    if (used.length) groups.push({ title, lanes: used });
  };
  const named = (list, name) => list.filter((c) => c.name === name);
  add('Boss', boss.map((b) => ({ ...lane(b.name, b.icon, named(you.boss, b.name), named(top.boss, b.name)), jump: true })));
  add('Adds', adds.map((name) => lane(name, null, named(you.adds, name), named(top.adds, name))));
  const gaps = (side) => side.pauses.list.map(([t, to]) => ({ t, end: to }));
  add('Not casting', [lane('Pauses of 5s or more', null, gaps(you), gaps(top))]);

  const rows = new Map();
  for (const c of [...you.timeline, ...top.timeline]) {
    if (c.t >= 0 && !rows.has(c.name)) rows.set(c.name, { name: c.name, icon: c.icon, item: c.item });
  }
  // What counts as a cooldown is judged on the whole fight, so lanes keep their place when the range changes.
  const count = (side, name) => side.timeline.filter((c) => c.t >= 0 && c.name === name).length;
  const few = Math.max(2, Math.ceil(Math.max(you.duration, top.duration) / 45_000));
  const all = [...rows.values()].map((r) => ({ ...r, uses: Math.max(count(you, r.name), count(top, r.name)) }));
  const lanes = (list) => list.map((r) => lane(r.name, r.icon, named(you.timeline, r.name), named(top.timeline, r.name)));
  add('Cooldowns and items', lanes(all.filter((r) => r.item || r.uses <= few).sort((a, b) => b.uses - a.uses).slice(0, MOST.cooldowns)));
  add('Main abilities', lanes(all.filter((r) => !r.item && r.uses > few).sort((a, b) => b.uses - a.uses).slice(0, MOST.main)));
  return groups;
}

function chart(you, top, end, readout, timing) {
  const sides = [['you', you], ['top', top]];
  const groups = lanesFor(you, top, end, timing);
  let bottom = 0;
  for (const g of groups) {
    bottom += HEAD;
    for (const l of g.lanes) {
      l.y = bottom;
      bottom += LANE;
    }
  }
  const height = bottom + AXIS;
  const labels = el('div', { class: 'lane-names' }, groups.flatMap((g) => [
    el('div', { class: 'head' }, g.title), ...g.lanes.map((l) => el('div', { title: l.name }, l.jump
      ? el('button', { type: 'button', onclick: () => next(l) }, icon(l.icon), l.name)
      : [icon(l.icon), l.name]))]));
  const scroller = el('div', { class: 'lanes', tabindex: 0, role: 'group', 'aria-label': 'Cast timeline. Use the left and right arrow keys to move through the fight. The lists below have the same casts.' });

  let time = null;
  let last = null;
  let x = () => 0;
  let hair = null;
  function show(next) {
    time = Math.max(0, Math.min(end, next));
    hair.setAttribute('x1', x(time));
    hair.setAttribute('x2', x(time));
    hair.removeAttribute('visibility');
    const last = (side) => side.timeline.filter((c) => c.t <= time).at(-1);
    const part = (kind, side, label) => {
      const c = last(side);
      const over = time > side.duration / 1000;
      return el('span', { class: `key ${kind}` }, `${label}: `, el('strong', {}, over ? 'Boss dead' : c ? c.name : 'Nothing yet'), !over && c && c.t >= 0 ? ` at ${clock(c.t * 1000)}` : '');
    };
    const now = you.boss.filter((c) => c.t <= time && c.end + 3 >= time).map((c) => c.name);
    const adds = [...new Set(you.adds.filter((c) => c.t <= time && c.end >= time && timing.adds.includes(c.name)).map((c) => c.name))];
    readout.replaceChildren(el('strong', {}, clock(time * 1000)), now.length > 0 && el('span', {}, 'Boss: ', el('strong', {}, now.join(', '))) || '',
      adds.length > 0 && el('span', {}, 'Adds: ', el('strong', {}, adds.join(', '))) || '', part('you', you, 'You'), part('top', top, top.name));
  }

  function draw() {
    const width = Math.max(scroller.clientWidth || 600, Math.min(end * 3, 3000));
    x = (t) => 6 + (t / end) * (width - 12);
    const tick = [5, 10, 15, 30, 60, 120].find((s) => (s / end) * width >= 52) ?? 300;
    const root = svg('svg', { width, height, 'aria-hidden': 'true' });
    for (let t = 0; t <= end; t += tick) {
      root.append(svg('line', { x1: x(t), x2: x(t), y1: 0, y2: height - AXIS, class: 'grid' }),
        svg('text', { x: x(t), y: height - 7, 'text-anchor': t === 0 ? 'start' : x(t) > width - 20 ? 'end' : 'middle' }, clock(t * 1000)));
    }
    for (const lane of groups.flatMap((g) => g.lanes)) {
      root.append(svg('line', { x1: 0, x2: width, y1: lane.y + LANE, y2: lane.y + LANE, class: 'grid' }));
      sides.forEach(([kind], row) => {
        for (const [from, to] of lane[kind]) {
          root.append(svg('rect', { x: x(from) - 1.5, y: lane.y + 2 + row * 10, width: Math.max(3, x(to) - x(from)), height: 9, class: kind }));
        }
      });
    }
    for (const [kind, side] of sides) {
      const over = side.duration / 1000;
      if (over < end) root.append(svg('line', { x1: x(over), x2: x(over), y1: 0, y2: height - AXIS, class: `over ${kind}` }));
    }
    hair = svg('line', { y1: 0, y2: height - AXIS, class: 'hair', visibility: 'hidden' });
    root.append(hair);
    scroller.replaceChildren(root);
    if (time !== null) show(time);
  }

  // Goes to one use of a boss ability, and says what both players pressed around it.
  function jump(moment) {
    show(moment.you.t);
    const pressed = (kind, side, label) => el('span', { class: `key ${kind}` }, `${label} pressed: `, el('strong', {}, grouped(side.pressed.map((name) => ({ name }))) || 'Nothing'));
    readout.replaceChildren(el('strong', {}, clock(moment.you.t * 1000)), el('span', {}, 'Boss: ', el('strong', {}, moment.names.join(' + '))),
      pressed('you', moment.you, 'You'), pressed('top', moment.top, top.name));
    scroller.scrollTo({ left: x(moment.you.t) - scroller.clientWidth / 2 });
  }
  // Each click on a boss ability moves on to its next use, then starts over.
  function next(lane) {
    const uses = timing.moments.filter((m) => m.names.includes(lane.name) && m.you.t <= end);
    if (uses.length) {
      const use = (last === lane.name && uses.find((m) => m.you.t > time)) || uses[0];
      last = lane.name;
      return jump(use);
    }
    const t = (lane.you[0] ?? lane.top[0])[0];
    show(t);
    scroller.scrollTo({ left: x(t) - scroller.clientWidth / 2 });
  }

  const point = (e) => {
    last = null;
    const box = scroller.firstChild.getBoundingClientRect();
    show(((e.clientX - box.left - 6) / (box.width - 12)) * end);
  };
  scroller.addEventListener('pointermove', point);
  scroller.addEventListener('pointerdown', point);
  scroller.addEventListener('keydown', (e) => {
    const move = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!move) return;
    e.preventDefault();
    show((time ?? 0) + move);
  });
  let drawn = 0;
  new ResizeObserver(() => {
    if (scroller.clientWidth === drawn) return;
    drawn = scroller.clientWidth;
    draw();
  }).observe(scroller);
  return { node: el('div', { class: 'timeline' }, labels, scroller), jump };
}

function table(you, top, end) {
  const cell = (side, from, to) => {
    if (from >= side.duration / 1000) return el('td', { class: 'muted' }, 'Boss dead');
    const text = grouped(side.timeline.filter((c) => c.t >= from && c.t < to));
    return el('td', { class: text ? null : 'miss' }, text || 'No casts');
  };
  const rows = [];
  const early = (side) => grouped(side.timeline.filter((c) => c.t < 0));
  if (early(you) || early(top)) {
    rows.push(el('tr', {}, el('th', { scope: 'row' }, 'Before pull'), el('td', {}, early(you) || '–'), el('td', {}, early(top) || '–')));
  }
  for (let from = 0; from < end; from += STEP) {
    rows.push(el('tr', {}, el('th', { scope: 'row' }, `${clock(from * 1000)}–${clock((from + STEP) * 1000)}`), cell(you, from, from + STEP), cell(top, from, from + STEP)));
  }
  return el('div', { class: 'scroll' }, el('table', { class: 'steps' },
    el('thead', {}, el('tr', {}, ['Time', 'You', top.name].map((h) => el('th', { scope: 'col' }, h)))), el('tbody', {}, rows)));
}

// What each player pressed around the same boss ability, even when the two kills run at a different pace.
function momentTable(moments, top, jump) {
  const cell = ({ t, pressed }) => el('td', { class: pressed.length ? null : 'miss' }, grouped(pressed.map((name) => ({ name }))) || 'Nothing', el('small', {}, `at ${clock(t * 1000)}`));
  return el('div', { class: 'scroll' }, el('table', { class: 'steps moments' },
    el('thead', {}, el('tr', {}, ['Boss', 'You pressed', `${top.name} pressed`].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, moments.map((m) => el('tr', {}, el('th', { scope: 'row' }, el('button', { type: 'button', class: 'jump', onclick: () => jump(m) }, m.names.join(' + '))), cell(m.you), cell(m.top))))));
}

function gapLine({ name, you, top, late }, them) {
  const times = (n) => `${n} time${n === 1 ? '' : 's'}`;
  const parts = [
    late >= 8 && `${them} first used it at ${clock(top[0] * 1000)}. You waited until ${clock(you[0] * 1000)}.`,
    top.length > you.length && `${them} used it ${times(top.length)}, you ${times(you.length)}.`,
  ].filter(Boolean);
  return el('li', {}, el('strong', {}, `${name}: `), parts.join(' '));
}

export function timelineSection(you, top, timing, byAbility) {
  const full = Math.max(you.duration, top.duration) / 1000;
  const body = el('div');
  const steps = el('div');
  const readout = el('p', { class: 'readout' });
  let current;
  const render = (limit) => {
    const end = Math.min(limit, full);
    readout.replaceChildren(el('span', { class: 'key you' }, 'Your kill'), el('span', { class: 'key top' }, `${top.name}'s kill`), el('span', { class: 'muted' }, 'Click a boss ability to jump to it, or move across the chart.'));
    const list = fold('Every cast, 10 seconds at a time', table(you, top, end));
    list.open = steps.querySelector('details')?.open ?? false;
    steps.replaceChildren(list);
    current = { ...chart(you, top, end, readout, timing), end };
    body.replaceChildren(current.node);
  };
  const range = el('select', { onchange: (e) => render(RANGES[e.target.value][1]) },
    RANGES.map(([label, limit], i) => el('option', { value: i, selected: limit === Infinity }, label)));
  const jump = (moment) => {
    if (moment.you.t > current.end) {
      range.value = RANGES.length - 1;
      render(Infinity);
    }
    readout.scrollIntoView({ block: 'start' });
    // A chart that was just drawn gets its size on the next frame.
    requestAnimationFrame(() => requestAnimationFrame(() => current.jump(moment)));
  };
  render(Infinity);
  return [
    el('h3', {}, 'Cast timeline'),
    timing.gaps.length > 0 && el('h4', {}, 'Biggest timing differences'),
    timing.gaps.length > 0 && el('ul', { class: 'statlines' }, timing.gaps.map((g) => gapLine(g, top.name))),
    el('label', { class: 'range' }, 'Show', range),
    readout, body, byAbility,
    timing.moments.length > 0 && fold('What you both pressed at each boss ability', momentTable(timing.moments, top, jump)),
    steps,
  ].filter(Boolean);
}
