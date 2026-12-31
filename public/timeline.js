// Both players' casts on one time axis, plus the same casts as a table in 10-second steps.
import { clock, el, fold } from './dom.js';

const LANES = 14;
const LANE = 30;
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

function chart(you, top, end, readout) {
  const sides = [['you', you], ['top', top]];
  const inRange = (side) => side.timeline.filter((c) => c.t >= 0 && c.t <= end);
  const totals = new Map();
  for (const [, side] of sides) {
    for (const c of inRange(side)) {
      const row = totals.get(c.name) ?? { name: c.name, count: 0, item: c.item };
      row.count++;
      totals.set(c.name, row);
    }
  }
  // Potions and runes first: they are few, and easy to miss among the spells.
  const lanes = [...totals.values()].sort((a, b) => b.item - a.item || b.count - a.count).slice(0, LANES);
  const height = lanes.length * LANE + AXIS;
  const labels = el('div', { class: 'lane-names', 'aria-hidden': 'true' }, lanes.map((l) => el('div', { title: l.name }, l.name)));
  const scroller = el('div', { class: 'lanes', tabindex: 0, role: 'group', 'aria-label': 'Cast timeline. Use the left and right arrow keys to move through the fight. The list below has the same casts.' });

  let time = null;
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
    readout.replaceChildren(el('strong', {}, clock(time * 1000)), part('you', you, 'You'), part('top', top, top.name));
  }

  function draw() {
    const width = Math.max(scroller.clientWidth || 600, Math.min(end * 5, 2400));
    x = (t) => 6 + (t / end) * (width - 12);
    const tick = [5, 10, 15, 30, 60, 120].find((s) => (s / end) * width >= 52) ?? 300;
    const root = svg('svg', { width, height, 'aria-hidden': 'true' });
    for (let t = 0; t <= end; t += tick) {
      root.append(svg('line', { x1: x(t), x2: x(t), y1: 0, y2: height - AXIS, class: 'grid' }),
        svg('text', { x: x(t), y: height - 7, 'text-anchor': t === 0 ? 'start' : x(t) > width - 20 ? 'end' : 'middle' }, clock(t * 1000)));
    }
    lanes.forEach((lane, i) => {
      root.append(svg('line', { x1: 0, x2: width, y1: (i + 1) * LANE, y2: (i + 1) * LANE, class: 'grid' }));
      sides.forEach(([kind, side], row) => {
        for (const c of inRange(side)) {
          if (c.name === lane.name) root.append(svg('rect', { x: x(c.t) - 1.5, y: i * LANE + 4 + row * 12, width: 3, height: 10, rx: 1, class: kind }));
        }
      });
    });
    for (const [kind, side] of sides) {
      const over = side.duration / 1000;
      if (over < end) root.append(svg('line', { x1: x(over), x2: x(over), y1: 0, y2: height - AXIS, class: `over ${kind}` }));
    }
    hair = svg('line', { y1: 0, y2: height - AXIS, class: 'hair', visibility: 'hidden' });
    root.append(hair);
    scroller.replaceChildren(root);
    if (time !== null) show(time);
  }

  const point = (e) => {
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
  return el('div', { class: 'timeline' }, labels, scroller);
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

export function timelineSection(you, top) {
  const full = Math.max(you.duration, top.duration) / 1000;
  const body = el('div');
  const readout = el('p', { class: 'readout' });
  const render = (limit) => {
    const end = Math.min(limit, full);
    readout.replaceChildren(el('span', { class: 'key you' }, 'You'), el('span', { class: 'key top' }, top.name), el('span', { class: 'muted' }, 'Move across the chart to see what each of you cast.'));
    const steps = fold('Show every cast, 10 seconds at a time', table(you, top, end));
    steps.open = body.querySelector('details')?.open ?? false;
    body.replaceChildren(chart(you, top, end, readout), steps);
  };
  render(60);
  return [
    el('h3', {}, 'Cast timeline'),
    el('label', { class: 'range' }, 'Show', el('select', { onchange: (e) => render(RANGES[e.target.value][1]) },
      RANGES.map(([label, limit], i) => el('option', { value: i, selected: limit === 60 }, label)))),
    readout, body,
  ];
}
