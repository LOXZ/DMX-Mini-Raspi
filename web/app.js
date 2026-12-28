'use strict';

const $ = (selector) => document.querySelector(selector);

/** Kleiner DOM-Helfer. Texte landen immer als Textknoten im Dokument (kein innerHTML). */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'style') el.style.cssText = value;
    else if (['value', 'checked', 'selected', 'disabled', 'hidden'].includes(key)) continue;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  // Erst nach den Kindern setzen, sonst greift der Wert bei <select> nicht
  for (const key of ['value', 'checked', 'selected', 'disabled', 'hidden']) {
    if (props && props[key] !== undefined) el[key] = props[key];
  }
  return el;
}

const ICONS = {
  light: ['M9 18h6', 'M10 21h4', 'M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.4 1.1 2.2h5c0-.8.4-1.6 1.1-2.2A6 6 0 0 0 12 3z'],
  loop: ['M17 2l4 4-4 4', 'M3 11V9a3 3 0 0 1 3-3h15', 'M7 22l-4-4 4-4', 'M21 13v2a3 3 0 0 1-3 3H3'],
  clock: [['circle', { cx: 12, cy: 12, r: 9 }], 'M12 7v5l3 2'],
  setup: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'],
  off: [['circle', { cx: 12, cy: 12, r: 8 }], 'M6.5 17.5l11-11'],
  circle: [['circle', { cx: 12, cy: 12, r: 8 }]],
  eight: ['M12 12c-2-3-4-5-6.5-5S2 9.5 2 12s1.5 5 3.5 5S10 15 12 12s4-5 6.5-5S22 9.5 22 12s-1.5 5-3.5 5S14 15 12 12z'],
  pan: ['M3 12h18', 'M6 9l-3 3 3 3', 'M18 9l3 3-3 3'],
  tilt: ['M12 3v18', 'M9 6l3-3 3 3', 'M9 18l3 3 3-3'],
  points: ['M4 18l5-11 5 7 6-9', ['circle', { cx: 4, cy: 18, r: 1.8 }], ['circle', { cx: 9, cy: 7, r: 1.8 }],
    ['circle', { cx: 14, cy: 14, r: 1.8 }], ['circle', { cx: 20, cy: 5, r: 1.8 }]],
  play: ['M8 5v14l11-7z'],
  stop: ['M7 7h10v10H7z'],
  plus: ['M12 5v14', 'M5 12h14'],
  edit: ['M4 20h4L19 9l-4-4L4 16v4z'],
  cube: ['M12 2l9 5v10l-9 5-9-5V7z', 'M3 7l9 5 9-5', 'M12 12v10'],
};

function icon(name, size = 24) {
  const NS = 'http://www.w3.org/2000/svg';
  const el = document.createElementNS(NS, 'svg');
  for (const [k, v] of [['viewBox', '0 0 24 24'], ['width', size], ['height', size], ['aria-hidden', 'true'], ['class', 'icon']]) {
    el.setAttribute(k, v);
  }
  for (const shape of ICONS[name]) {
    const [tag, attrs] = typeof shape === 'string' ? ['path', { d: shape }] : shape;
    const child = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) child.setAttribute(k, v);
    el.append(child);
  }
  return el;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const percent = (v) => Math.round((v / 255) * 100) + ' %';
const round = (v, digits = 1) => Math.round(v * 10 ** digits) / 10 ** digits;
const structuredCopy = (value) => JSON.parse(JSON.stringify(value));

/** Dauer in Sekunden, lesbar. */
function duration(value) {
  const s = Number(value);
  if (s < 10) return String(round(s, 1)).replace('.', ',') + ' s';
  const total = Math.round(s);
  if (total < 60) return total + ' s';
  if (total >= 3600) {
    const minutes = Math.round((total % 3600) / 60);
    return Math.floor(total / 3600) + ' h' + (minutes ? ` ${minutes} min` : '');
  }
  const rest = total % 60;
  return rest ? `${Math.floor(total / 60)}:${String(rest).padStart(2, '0')} min` : `${total / 60} min`;
}

const storage = {
  get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* privater Modus */ } },
};

let S = null; // Konfiguration
let L = null; // Live-Werte
let page = 'live';
let groupKey = 'all'; // Gruppe, 'all' oder 'hazer'
const picked = new Set(); // einzelne Geräte innerhalb der Gruppe
let editScenes = false;
let showHelp = storage.get('dmx-help') !== 'hidden';
let channelsOpen = false;
let updaters = [];
let dialogUpdaters = [];
const lastColor = {};
const fxPending = {};
const flashOffs = new Set();

const PAGES = [['live', 'Licht', 'light'], ['stage', 'Raum', 'cube'], ['programs', 'Abläufe', 'loop'],
  ['timer', 'Zeitplan', 'clock'], ['setup', 'Einrichten', 'setup']];

const COLORS = [
  ['Warmweiß', '#ffb060', { w: 180, a: 255, rgb: [255, 140, 45] }],
  ['Kaltweiß', '#dde8ff', { w: 255, b: 60, rgb: [200, 220, 255] }],
  ['Rot', '#ff0000', { r: 255 }],
  ['Orange', '#ff6a00', { r: 255, g: 90 }],
  ['Amber', '#ffa000', { r: 80, a: 255, rgb: [255, 120, 0] }],
  ['Gelb', '#ffe000', { r: 255, g: 200 }],
  ['Grün', '#00e000', { g: 255 }],
  ['Türkis', '#00ffaa', { g: 255, b: 120 }],
  ['Cyan', '#00e5ff', { g: 220, b: 255 }],
  ['Blau', '#0030ff', { b: 255 }],
  ['Lila', '#7a00ff', { r: 120, b: 255 }],
  ['Magenta', '#ff00c8', { r: 255, b: 180 }],
  ['Pink', '#ff4080', { r: 255, g: 40, b: 100 }],
  ['UV', '#5a00c8', { uv: 255, rgb: [60, 0, 255] }],
];
const colorNamed = (name) => COLORS.find(([n]) => n === name)[2];

const EFFECTS = { rainbow: 'Regenbogen', colorfade: 'Farbverlauf', runner: 'Lauflicht', pulse: 'Pulsieren' };
const EFFECT_HINTS = {
  rainbow: 'Alle Farben nacheinander', colorfade: 'Weich zwischen deinen Farben',
  runner: 'Ein Lichtpunkt wandert über die Geräte', pulse: 'Langsam heller und dunkler',
};
/** Name eines Farbeffekts; eigene Effekte tragen ihren Namen mit. */
const fxName = (p) => (p.effect === 'steps' ? p.label || 'Eigener Effekt' : EFFECTS[p.effect]);
const STEP_COLORS = [['Aus', '#000000', {}], ...COLORS];
const sameColor = (a, b) => ['r', 'g', 'b', 'w', 'a', 'uv'].every((k) => (a[k] || 0) === (b[k] || 0));

/** CSS-Farbe für eine Lichtfarbe: die Vorgabe, sonst die Ersatzfarbe oder RGB. */
function colorCss(c) {
  const preset = STEP_COLORS.find(([, , v]) => sameColor(v, c));
  if (preset) return preset[1];
  const [r, g, b] = c.rgb || [Math.min(255, (c.r || 0) + (c.w || 0) + (c.a || 0)),
    Math.min(255, (c.g || 0) + (c.w || 0) + (c.a || 0) / 2), Math.min(255, (c.b || 0) + (c.w || 0))];
  return `rgb(${r},${g},${b})`;
}

/** Vorschau eines eigenen Effekts: harte Kanten fürs Zeigen, Verläufe fürs Überblenden. */
function stepsGradient(steps) {
  const total = steps.reduce((sum, st) => sum + Number(st.hold) + Number(st.fade), 0);
  if (!steps.length || total <= 0) return '#20242d';
  let at = 0;
  const stops = [];
  for (const st of steps) {
    const css = colorCss(st.color);
    stops.push(`${css} ${round((at / total) * 100, 2)}%`);
    at += Number(st.hold);
    stops.push(`${css} ${round((at / total) * 100, 2)}%`);
    at += Number(st.fade);
  }
  if (Number(steps[steps.length - 1].fade)) stops.push(`${colorCss(steps[0].color)} 100%`);
  return `linear-gradient(90deg,${stops.join(',')})`;
}

const FX_DEFAULTS = {
  rainbow: { period: 30, spread: 1, colors: [] },
  colorfade: { period: 20, spread: 0.5, colors: ['Warmweiß', 'Amber', 'Rot', 'Magenta'].map(colorNamed) },
  runner: { period: 4, spread: 1, colors: ['Blau', 'Magenta'].map(colorNamed) },
  pulse: { period: 4, spread: 0, colors: ['Blau'].map(colorNamed) },
};
const COLOR_SPEED = [120, 1]; // Durchlauf in Sekunden: langsam, schnell
const MOVE_SPEED = [120, 2];
const toPeriod = (v, [slow, fast]) => slow * (fast / slow) ** (v / 100);
const toSpeed = (period, [slow, fast]) =>
  Math.max(0, Math.min(100, Math.round((100 * Math.log(period / slow)) / Math.log(fast / slow))));

const MOVES = [
  ['circle', 'Kreis', { shape: 'circle', angle: 0 }],
  ['eight', 'Acht', { shape: 'eight', angle: 0 }],
  ['pan', 'Schwenken', { shape: 'line', angle: 0 }],
  ['tilt', 'Nicken', { shape: 'line', angle: 90 }],
  ['points', 'Eigene', { shape: 'points' }],
];
const moveId = (p) => (p.shape === 'line' ? (p.angle >= 45 ? 'tilt' : 'pan') : p.shape);
const moveName = (p) => (MOVES.find(([id]) => id === moveId(p)) || [null, 'Bewegung'])[1];
const SHAPES = { circle: 'Kreis', eight: 'Acht', line: 'Schwenken / Nicken', points: 'Eigene Wegpunkte' };

const TYPES = {
  dimmer: 'Dimmer', dimmer_fine: 'Dimmer fein', red: 'Rot', green: 'Grün', blue: 'Blau', white: 'Weiß',
  amber: 'Amber', uv: 'UV', pan: 'Pan', pan_fine: 'Pan fein', tilt: 'Tilt', tilt_fine: 'Tilt fein',
  pt_speed: 'Pan/Tilt-Tempo', strobe: 'Strobe/Shutter', color_macro: 'Farbmakro', effect: 'Effekt',
  haze: 'Dunst', fan: 'Lüfter', other: 'Sonstiges',
};
const KINDS = { par: 'PAR', bar: 'LED-Bar', movinghead: 'Moving Head', hazer: 'Hazer', other: 'Sonstiges' };
const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const COLOR_CHANNELS = ['red', 'green', 'blue', 'white', 'amber', 'uv'];

/* ------------------------------------------------------------ Server */

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || response.statusText);
  return data;
}

async function api(action, payload) {
  try {
    return await request('/api/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}),
    });
  } catch (error) {
    toast(error.message, true);
    return null;
  }
}

/** Für Knöpfe: ausführen und Anzeige sofort auffrischen. */
async function act(action, payload) {
  const result = await api(action, payload);
  await refresh();
  return result;
}

const queue = new Map();
const pumping = new Set();

/** Für Schieberegler: je Ziel nur eine Anfrage unterwegs, der letzte Wert kommt immer an. */
function send(id, action, payload) {
  queue.set(id, [action, payload]);
  if (!pumping.has(id)) pump(id);
}

async function pump(id) {
  pumping.add(id);
  while (queue.has(id)) {
    const [action, payload] = queue.get(id);
    queue.delete(id);
    await api(action, payload);
    await sleep(40);
  }
  pumping.delete(id);
}

let refreshing = null;
function refresh() {
  if (!refreshing) refreshing = doRefresh().finally(() => { refreshing = null; });
  return refreshing;
}

async function doRefresh() {
  L = await request('/api/live');
  if (!S || S.rev !== L.rev) {
    S = await request('/api/show');
    for (const id of [...picked]) if (!device(id)) picked.delete(id);
    if (groupKey === 'hazer' ? !hazers().length : !groups().some((g) => g.id === groupKey)) groupKey = 'all';
    render();
  }
  updateHeader();
  runUpdaters();
}

function runUpdaters() {
  for (const update of [...updaters, ...dialogUpdaters]) update();
}

/* ------------------------------------------------------------ Hilfen */

const device = (id) => S.devices.find((d) => d.id === id);
const lights = () => S.devices.filter((d) => d.kind !== 'hazer');
const hazers = () => S.devices.filter((d) => d.kind === 'hazer');
const hasType = (d, type) => d.channels.some((c) => c.type === type);
const isMover = (d) => hasType(d, 'pan') || hasType(d, 'tilt');
const heads = () => lights().filter(isMover);
const hasColor = (d) => d.channels.some((c) => COLOR_CHANNELS.includes(c.type));
const valuesOf = (id) => (L.values[id] || {});

function levelOf(id) {
  const d = device(id);
  const channel = d && d.channels.find((c) => c.type === 'dimmer');
  return valuesOf(id)[channel ? channel.key : 'vdim'];
}

/** „Alle Lichter“ und die eingerichteten Gruppen (ohne Hazer). */
function groups() {
  const isLight = (id) => { const d = device(id); return d && d.kind !== 'hazer'; };
  const list = [{ id: 'all', name: 'Alle Lichter', devices: lights().map((d) => d.id) }];
  for (const g of S.groups) {
    const ids = g.devices.filter(isLight);
    if (ids.length) list.push({ ...g, devices: ids });
  }
  return list;
}

const currentGroup = () => groups().find((g) => g.id === groupKey) || groups()[0];

function targetIds() {
  const g = currentGroup();
  const chosen = g.devices.filter((id) => picked.has(id));
  return chosen.length ? chosen : g.devices;
}

function hash(text) {
  let x = 5381;
  for (const ch of text) x = (x * 33 + ch.charCodeAt(0)) >>> 0;
  return x.toString(36);
}

/** Name, unter dem der Effekt der aktuellen Auswahl läuft. */
function selKey() {
  const ids = targetIds();
  return ids.length === currentGroup().devices.length ? currentGroup().id : 'sel-' + hash([...ids].sort().join(','));
}

/** Effekt (slot color) oder Bewegung (slot move), der alle diese Geräte gerade steuert. */
function fxRun(slot, ids) {
  if (!ids.length) return null;
  const covering = L.runs.filter((r) => r.slot === slot && ids.every((id) => r.devices.includes(id)));
  return covering.find((r) => r.id === `fx:${selKey()}:${slot}`) || covering[covering.length - 1] || null;
}

const runProgram = (run) => (run ? run.program || S.programs.find((p) => p.id === run.id) || null : null);
const touchedBy = (slot, ids) => L.runs.some((r) => r.slot === slot && ids.some((id) => r.devices.includes(id)));
const runName = (run) => (S.programs.find((p) => p.id === (run.owner || run.id)) || {}).name || 'Ablauf';

/** Einstellungen des Effekts inklusive gerade gesendeter, noch nicht bestätigter Änderungen. */
function fxView(slot, ids) {
  const program = runProgram(fxRun(slot, ids));
  if (!program) return null;
  const pending = fxPending[selKey() + slot];
  return pending && Date.now() - pending.at < 2500 ? { ...program, ...pending.change } : program;
}

function cleanFx(program) {
  const out = { ...program };
  for (const key of ['id', 'name', 'kind', 'devices']) delete out[key];
  return out;
}

function startFx(slot, ids, program, run) {
  delete fxPending[selKey() + slot];
  return act('fx', { key: selKey(), slot, devices: ids, program: program && cleanFx(program), inherit: run ? run.id : null });
}

function updateFx(slot, ids, change) {
  const run = fxRun(slot, ids);
  const current = runProgram(run);
  if (!current) return;
  const key = selKey() + slot;
  const pending = fxPending[key] && Date.now() - fxPending[key].at < 2500 ? fxPending[key].change : {};
  const merged = { ...pending, ...change };
  fxPending[key] = { change: merged, at: Date.now() };
  send('fx' + slot, 'fx', { key: selKey(), slot, devices: ids, program: cleanFx({ ...current, ...merged }), inherit: run.id });
}

let toastTimer;
function toast(message, error) {
  const el = $('#toast');
  el.textContent = message;
  el.className = error ? 'error' : '';
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}

/** Schieberegler, der Live-Werten folgt, solange man ihn nicht selbst bewegt. */
function slider(label, options, get, set, list = updaters) {
  const { min = 0, max = 255, step = 1, format = String, bare = false, commit } = options;
  const input = h('input', { type: 'range', min, max, step, 'aria-label': label });
  const output = h('output');
  let touched = 0;
  const fill = () => input.style.setProperty('--p', ((input.value - min) / (max - min)) * 100 + '%');
  input.addEventListener('input', () => {
    touched = Date.now();
    output.textContent = format(input.value);
    fill();
    if (set) set(Number(input.value));
  });
  if (commit) input.addEventListener('change', () => commit(Number(input.value)));
  const update = () => {
    if (Date.now() - touched < 1500) return;
    const value = get();
    if (value === undefined || value === null || Number.isNaN(value)) return;
    input.value = value;
    output.textContent = format(input.value);
    fill();
  };
  update();
  if (list) list.push(update);
  return h('label', { class: 'slider' + (bare ? ' bare' : '') }, bare ? null : h('span', {}, label), input, output);
}

/** Regler in Formularen: ändert nur das übergebene Objekt. */
function formSlider(label, target, key, options) {
  return slider(label, options, () => target[key], (v) => { target[key] = v; }, null);
}

/** Baut seinen Inhalt neu, sobald sich die Signatur ändert (z. B. ein anderer Effekt läuft). */
function reactive(signature, build) {
  const box = h('div');
  let last = null;
  let local = [];
  const update = () => {
    const now = signature();
    if (now === last) { local.forEach((u) => u()); return; }
    last = now;
    local = [];
    box.replaceChildren(...[].concat(build(local)).flat().filter(Boolean));
  };
  update();
  updaters.push(update);
  return box;
}

function confirmButton(label, action) {
  let armed = 0;
  const el = h('button', {
    type: 'button',
    onclick: () => {
      if (Date.now() - armed < 3000) { armed = 0; action(); return; }
      armed = Date.now();
      el.textContent = 'Wirklich?';
      el.classList.add('danger');
      setTimeout(() => { el.textContent = label; el.classList.remove('danger'); }, 3000);
    },
  }, label);
  return el;
}

const button = (label, onclick, cls) => h('button', { type: 'button', class: cls, onclick }, label);
const field = (label, control) => h('label', { class: 'field' }, h('span', {}, label), control);
const hint = (text) => h('p', { class: 'hint' }, text);

function block(title, text, ...content) {
  return h('div', { class: 'block' }, h('h3', {}, title), text ? hint(text) : null, ...content);
}

function select(options, value, onchange) {
  return h('select', { value, onchange: (e) => onchange(e.target.value) },
    options.map(([v, text]) => h('option', { value: v }, text)));
}

function textInput(target, key, props) {
  return h('input', {
    type: 'text', value: target[key] ?? '', maxlength: 60, ...props,
    oninput: (e) => { target[key] = e.target.value; },
  });
}

function numberInput(target, key, min, max, step = 1) {
  return h('input', {
    type: 'number', min, max, step, value: target[key], inputmode: 'decimal',
    oninput: (e) => { target[key] = Number(e.target.value); },
  });
}

function checkbox(label, checked, onchange) {
  return h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked, onchange: (e) => onchange(e.target.checked) }), label);
}

function switchToggle(checked, onchange, label) {
  return h('label', { class: 'switch', title: label },
    h('input', { type: 'checkbox', checked, 'aria-label': label, onchange: (e) => onchange(e.target.checked) }),
    h('span', { class: 'knob' }));
}

/** Geräteauswahl als Kästchen, arbeitet direkt auf einem Array. */
function devicePicker(devices, list, onchange) {
  const box = h('div', { class: 'row' });
  const draw = () => {
    box.replaceChildren(
      ...devices.map((d) => checkbox(d.name, list.includes(d.id), (on) => {
        const i = list.indexOf(d.id);
        if (on && i < 0) list.push(d.id);
        if (!on && i >= 0) list.splice(i, 1);
        if (onchange) onchange();
      })),
      button('alle', () => { list.splice(0, list.length, ...devices.map((d) => d.id)); draw(); if (onchange) onchange(); }, 'small'),
      button('keine', () => { list.splice(0); draw(); if (onchange) onchange(); }, 'small'),
    );
  };
  draw();
  return box;
}

function paintStrip(strip, colors) {
  if (strip.childElementCount !== colors.length) strip.replaceChildren(...colors.map(() => h('i')));
  colors.forEach((c, i) => { strip.children[i].style.background = c; });
}

function swatch(name, css, on, onclick) {
  const dot = h('span', { class: 'dot' });
  dot.style.background = css;
  return h('button', { type: 'button', class: 'swatch' + (on ? ' on' : ''), title: name, 'aria-label': name, 'aria-pressed': on, onclick },
    dot, h('span', { class: 'label' }, name));
}

function hexColor(hex) {
  return { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) };
}

/** Steuerfeld für Pan (waagrecht) und Tilt (senkrecht). */
function positionControl(getIds, list = updaters) {
  const dot = h('div', { class: 'dot' });
  const pad = h('div', { class: 'pad', title: 'Ziehen: links/rechts = Pan, oben/unten = Tilt' }, dot);
  let touched = 0;
  let dragging = false;
  const first = () => getIds()[0];
  const current = (type) => {
    const d = device(first());
    if (!d) return 0.5;
    const values = valuesOf(d.id);
    const coarse = d.channels.find((c) => c.type === type);
    const fine = d.channels.find((c) => c.type === type + '_fine');
    if (!coarse) return 0.5;
    return fine ? (values[coarse.key] * 256 + values[fine.key]) / 65535 : values[coarse.key] / 255;
  };
  const place = (x, y) => { dot.style.left = x * 100 + '%'; dot.style.top = y * 100 + '%'; };
  const move = (event) => {
    const box = pad.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    const y = Math.min(1, Math.max(0, (event.clientY - box.top) / box.height));
    touched = Date.now();
    place(x, y);
    send('pad', 'position', { devices: getIds(), pan: x, tilt: y });
  };
  pad.addEventListener('pointerdown', (e) => { dragging = true; pad.setPointerCapture(e.pointerId); move(e); });
  pad.addEventListener('pointermove', (e) => { if (dragging) move(e); });
  pad.addEventListener('pointerup', () => { dragging = false; });
  pad.addEventListener('pointercancel', () => { dragging = false; });
  const update = () => { if (!dragging && Date.now() - touched > 1500) place(current('pan'), current('tilt')); };
  update();
  list.push(update);
  const range = (key) => (device(first()) || {})[key] || 0;
  return h('div', {},
    pad,
    slider('Pan', { min: 0, max: 1, step: 0.001, format: (v) => Math.round(v * range('panRange')) + '°' },
      () => current('pan'), (v) => send('pan', 'position', { devices: getIds(), pan: v }), list),
    slider('Tilt', { min: 0, max: 1, step: 0.001, format: (v) => Math.round(v * range('tiltRange')) + '°' },
      () => current('tilt'), (v) => send('tilt', 'position', { devices: getIds(), tilt: v }), list));
}

/* ------------------------------------------------------------ Kopfzeile */

function updateHeader() {
  const status = $('#status');
  const out = L.output;
  status.textContent = `${out.label} · ${L.time}` + (out.error ? ` · ${out.error}` : '');
  status.title = out.error || out.path || '';
  status.classList.toggle('ok', out.ok);
  const master = $('#master');
  if (Date.now() - Number(master.dataset.touched || 0) > 1500) master.value = L.master;
  master.style.setProperty('--p', (master.value / 255) * 100 + '%');
  $('#masterout').textContent = percent(master.value);
  const blackout = $('#blackout');
  blackout.classList.toggle('warn', L.blackout);
  blackout.textContent = L.blackout ? 'Licht an' : 'Dunkel';

  const banner = $('#banner');
  const text = L.blackout ? 'Das Licht ist dunkelgeschaltet. Abläufe laufen im Hintergrund weiter.'
    : Number(L.master) === 0 ? 'Die Gesamthelligkeit steht auf 0 %, deshalb bleibt alles dunkel.' : '';
  if (banner.dataset.text !== text) {
    banner.dataset.text = text;
    banner.hidden = !text;
    banner.replaceChildren(h('span', { class: 'grow' }, text), L.blackout
      ? button('Licht wieder an', () => act('blackout', { on: false }), 'small')
      : button('Auf 100 %', () => act('master', { value: 255 }), 'small'));
  }

  const running = $('#running');
  const signature = L.running.map((id) => id + ':' + (S.programs.find((p) => p.id === id) || {}).name).join('|');
  if (running.dataset.signature !== signature) {
    running.dataset.signature = signature;
    running.replaceChildren(...(L.running.length ? [h('span', { class: 'hint' }, 'Läuft:')] : []),
      ...L.running.map((id) => {
        const program = S.programs.find((p) => p.id === id);
        return h('button', { type: 'button', class: 'chip on', title: 'Antippen zum Stoppen', onclick: () => act('program.stop', { id }) },
          icon('stop', 14), program ? program.name : id);
      }));
  }
}

/* ------------------------------------------------------------ Licht */

function viewLive() {
  return h('div', {},
    showHelp ? helpCard() : null,
    h('div', { class: 'live' },
      h('div', { class: 'col' }, sectionScenes(), sectionGroups(), sectionFlash()),
      h('div', { class: 'col' }, groupKey === 'hazer' ? panelHazer() : panelLights())));
}

function helpCard() {
  return h('div', { class: 'help' },
    h('div', { class: 'grow' },
      h('strong', {}, 'So funktioniert’s'),
      h('ol', {},
        h('li', {}, h('b', {}, 'Stimmung antippen'), ' – fertig, das Licht blendet hinüber.'),
        h('li', {}, h('b', {}, 'Selbst gestalten:'), ' eine Gruppe wählen (z. B. PARs), dann Farbe, Farbeffekt oder Bewegung antippen.'),
        h('li', {}, h('b', {}, 'Gefällt es dir?'), ' Mit „Jetzige Stimmung speichern“ bekommt es eine eigene Kachel.'),
        h('li', {}, 'Unter ', h('b', {}, 'Raum'), ' siehst du alles in 3D, wählst Lichter durch Antippen und richtest Moving Heads auf Punkte im Raum.'),
        h('li', {}, 'Unter ', h('b', {}, 'Abläufe'), ' wechseln Stimmungen von selbst, unter ', h('b', {}, 'Zeitplan'), ' zu festen Uhrzeiten.'))),
    button('Verstanden', () => { showHelp = false; storage.set('dmx-help', 'hidden'); render(); }, 'small'));
}

function sceneBackground(scene) {
  const fx = scene.fx.filter((f) => f.slot === 'color');
  if (fx.some((f) => f.effect === 'rainbow')) {
    return 'linear-gradient(90deg,#ff3b3b,#ffd400,#2ee05a,#00c8ff,#3a5bff,#c43bff)';
  }
  const effectColors = fx.flatMap((f) => f.colors);
  const fixed = scene.colors.filter((c) => !effectColors.includes(c));
  const all = [...new Set([...effectColors, ...fixed])].slice(0, 8);
  const colors = all.length ? all : ['#20242d'];
  return colors.length === 1 ? colors[0] : `linear-gradient(90deg,${colors.join(',')})`;
}

const fxLabels = (fx) => fx.map((f) => (f.slot === 'move' ? moveName(f) : fxName(f))).filter(Boolean);

function sectionScenes() {
  const tiles = S.scenes.map((scene) => {
    const glow = h('span', { class: 'glow' });
    glow.style.background = sceneBackground(scene);
    const tile = h('button', {
      type: 'button', class: 'scene',
      title: editScenes ? 'Stimmung ändern' : `„${scene.name}“ abrufen (${duration(scene.fade)} überblenden)`,
      onclick: () => (editScenes ? sceneDialog(scene) : act('scene.recall', { id: scene.id })),
    }, glow, h('span', { class: 'name' }, scene.name), h('span', { class: 'tags' }, fxLabels(scene.fx).join(' · ')),
    editScenes ? h('span', { class: 'corner' }, icon('edit', 18)) : null);
    const update = () => tile.classList.toggle('on', !editScenes && L.scene === scene.id);
    update();
    updaters.push(update);
    return tile;
  });
  tiles.push(h('button', { type: 'button', class: 'scene add', onclick: () => sceneDialog(null) },
    icon('plus', 22), h('span', { class: 'name' }, 'Jetzige Stimmung speichern')));
  return h('section', { class: 'sec scenes-sec' },
    h('div', { class: 'sechead' }, h('h2', {}, 'Stimmungen'),
      S.scenes.length ? button(editScenes ? 'Fertig' : 'Bearbeiten', () => { editScenes = !editScenes; render(); },
        'small' + (editScenes ? ' active' : '')) : null),
    hint(editScenes ? 'Tippe eine Stimmung an, um sie umzubenennen, neu zu speichern oder zu löschen.'
      : 'Antippen genügt: Das Licht blendet weich hinüber.'),
    h('div', { class: 'scenes' }, tiles));
}

function sectionGroups() {
  const tiles = groups().map(groupTile);
  if (hazers().length) tiles.push(hazerTile());
  const parts = [h('h2', {}, 'Was möchtest du einstellen?'), h('div', { class: 'groups' }, tiles)];
  const g = currentGroup();
  if (groupKey !== 'hazer' && g.devices.length > 1) {
    const chips = h('div', { class: 'chips' },
      g.devices.map((id) => h('button', {
        type: 'button', class: 'chip' + (picked.has(id) ? ' on' : ''), 'aria-pressed': picked.has(id),
        onclick: () => { if (!picked.delete(id)) picked.add(id); render(); },
      }, device(id).name)),
      picked.size ? button('Wieder alle', () => { picked.clear(); render(); }, 'small') : null);
    parts.push(h('details', { class: 'more single', open: picked.size ? '' : undefined },
      h('summary', {}, picked.size ? `Nur ${picked.size} von ${g.devices.length} gewählt` : 'Nur einzelne Geräte einstellen'), chips));
  }
  return h('section', { class: 'sec groups-sec' }, ...parts);
}

function groupTile(g) {
  const strip = h('span', { class: 'strip' });
  const state = h('span', { class: 'state' });
  const on = groupKey === g.id;
  const tile = h('button', {
    type: 'button', class: 'group' + (on ? ' on' : ''), 'aria-pressed': on,
    onclick: () => { groupKey = g.id; picked.clear(); render(); },
  }, h('span', { class: 'name' }, g.name), strip, state);
  const update = () => {
    paintStrip(strip, g.devices.length ? g.devices.flatMap((id) => (L.preview[id] || {}).colors || ['#000000']) : ['#000000']);
    state.textContent = groupState(g.devices);
  };
  update();
  updaters.push(update);
  return tile;
}

function groupState(ids) {
  if (!ids.length) return 'Keine Geräte';
  const touching = (slot) => L.runs.find((r) => r.slot === slot && ids.some((id) => r.devices.includes(id)));
  const chase = touching('chase');
  const color = runProgram(touching('color'));
  const move = runProgram(touching('move'));
  const lit = ids.some((id) => ((L.preview[id] || {}).colors || []).some((c) => c !== '#000000'));
  if (!lit) return ['Aus', move && moveName(move)].filter(Boolean).join(' · ');
  const parts = [chase && runName(chase), color && fxName(color), move && moveName(move)].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'An · ' + percent(levelOf(ids[0]) ?? 255);
}

function hazerState() {
  const z = L.hazer;
  if (L.flash.includes('haze')) return 'Voll (gehalten)';
  if (z.intervalOn) return z.output ? 'Intervall · nebelt gerade' : 'Intervall · wartet';
  if (z.output) return 'An · ' + percent(z.output);
  return z.autoStopped ? 'Aus (automatisch abgeschaltet)' : 'Aus';
}

function hazerTile() {
  const bar = h('i');
  const state = h('span', { class: 'state' });
  const on = groupKey === 'hazer';
  const tile = h('button', {
    type: 'button', class: 'group' + (on ? ' on' : ''), 'aria-pressed': on,
    onclick: () => { groupKey = 'hazer'; picked.clear(); render(); },
  }, h('span', { class: 'name' }, 'Nebel'), h('span', { class: 'strip haze' }, bar), state);
  const update = () => {
    bar.style.width = Math.round((L.hazer.output / 255) * 100) + '%';
    state.textContent = hazerState();
  };
  update();
  updaters.push(update);
  return tile;
}

/** Bedienfeld für die gewählten Lichter; extra(movers) fügt Blöcke für Moving Heads hinzu. */
function panelLights(extra) {
  const ids = targetIds();
  const chosen = ids.map(device).filter(Boolean);
  if (!chosen.length) {
    return h('section', { class: 'sec panel' },
      h('h2', {}, 'Noch keine Lichter'),
      hint('Unter „Einrichten“ legst du deine Geräte an.'),
      button('Zu „Einrichten“', () => { page = 'setup'; render(); }, 'primary'));
  }
  const title = !picked.size ? currentGroup().name
    : chosen.length <= 3 ? chosen.map((d) => d.name).join(', ') : `${chosen.length} ausgewählte Lichter`;
  const movers = chosen.filter(isMover).map((d) => d.id);
  const parts = [
    h('div', { class: 'paneltitle' }, h('h2', {}, title),
      h('span', { class: 'hint' }, `${chosen.length} ${chosen.length === 1 ? 'Gerät' : 'Geräte'}`)),
    block('Helligkeit', null, brightness(ids)),
  ];
  if (movers.length && extra) parts.push(...extra(movers));
  if (chosen.some(hasColor)) {
    parts.push(
      block('Farbe', 'Eine feste Farbe für alle gewählten Lichter.', palette(ids, chosen)),
      block('Farbeffekt', 'Die Farben wechseln von selbst, bis du „Aus“ oder eine feste Farbe wählst.', colorFx(ids)));
  }
  if (movers.length) {
    parts.push(
      block('Bewegung', 'Die Moving Heads bewegen sich von selbst um ihre Position.', moveFx(movers)),
      block('Position', 'Ziehe den Punkt, um die Köpfe auszurichten. Läuft eine Bewegung, verschiebst du damit ihre Mitte.',
        positionControl(() => movers),
        h('div', { class: 'row' }, button('Zur Mitte', () => act('position', { devices: movers, pan: 0.5, tilt: 0.5 }), 'small'))));
  }
  parts.push(channelDetails(chosen),
    h('div', { class: 'row end' }, button('Als Stimmung speichern', () => sceneDialog(null), 'primary')));
  return h('section', { class: 'sec panel' }, ...parts);
}

function brightness(ids) {
  return h('div', {},
    slider('Helligkeit', { format: percent, bare: true }, () => levelOf(ids[0]),
      (v) => send('level', 'level', { devices: ids, level: v })),
    h('div', { class: 'row' }, [['Aus', 0], ['25 %', 64], ['50 %', 128], ['Voll', 255]].map(([label, level]) =>
      button(label, () => act('level', { devices: ids, level }), 'small'))));
}

const colorZone = {}; // gewählter Farbbereich je Auswahl, null = ganzer Kopf

/** Farbbereiche, die alle gewählten Farbgeräte gemeinsam haben (z. B. Innen und Außen). */
function zonesOf(chosen) {
  const lit = chosen.filter(hasColor);
  let common = null;
  for (const d of lit) {
    const zones = (profileById(d.profile) || {}).zones;
    const heads = [...new Set(d.channels.filter((c) => COLOR_CHANNELS.includes(c.type)).map((c) => c.head || 0))].sort((a, b) => a - b);
    if (!zones || heads.length < 2) return null;
    const list = heads.map((head) => ({ head, label: zones[head] || `Bereich ${head + 1}` }));
    if (common && JSON.stringify(common) !== JSON.stringify(list)) return null;
    common = list;
  }
  return common;
}

function palette(ids, chosen) {
  const key = selKey();
  const zones = zonesOf(chosen);
  const zone = () => (zones && zones.some((z) => z.head === colorZone[key]) ? colorZone[key] : null);
  const memo = () => key + (zone() === null ? '' : ':zone' + zone());
  return reactive(() => (touchedBy('color', ids) ? 'fx' : 'static:' + (lastColor[memo()] || '')) + '|' + zone(), (local) => {
    const effect = touchedBy('color', ids);
    const head = zone();
    const target = head === null ? {} : { head };
    const swatches = [['Schwarz', '#000000', {}], ...COLORS].map(([name, css, value]) => swatch(name, css, !effect && lastColor[memo()] === name, () => {
      lastColor[memo()] = name;
      act('color', { devices: ids, color: value, ...target });
      runUpdaters();
    }));
    const picker = h('input', {
      type: 'color', value: lastColor[memo() + ':custom'] || '#ff8800', 'aria-label': 'Eigene Farbe',
      oninput: (e) => send('color', 'color', { devices: ids, color: hexColor(e.target.value), ...target }),
      onchange: (e) => { lastColor[memo()] = 'custom'; lastColor[memo() + ':custom'] = e.target.value; },
    });
    const custom = h('label', { class: 'swatch custom' + (!effect && lastColor[memo()] === 'custom' ? ' on' : ''), title: 'Eigene Farbe wählen' },
      picker, h('span', { class: 'label' }, 'Eigene'));
    const chooser = zones ? h('div', { class: 'zones' },
      h('span', { class: 'label' }, 'Bereich'),
      segmentedChoice([['all', 'Ganzer Kopf'], ...zones.map((z) => [String(z.head), z.label])], head === null ? 'all' : String(head),
        (v) => { colorZone[key] = v === 'all' ? null : Number(v); runUpdaters(); })) : null;
    let zoneLevel = null;
    if (head !== null) {
      const owner = chosen.find((d) => hasColor(d) && (profileById(d.profile) || {}).zones);
      zoneLevel = slider('Helligkeit', { format: percent }, () => valuesOf(owner.id)['zl' + head] ?? 255,
        (v) => send('zl' + head, 'level', { devices: ids, level: v, head }), local);
    }
    return [chooser, zoneLevel, h('div', { class: 'swatches' }, swatches, custom), whiteExtras(ids, chosen, local, head)];
  });
}

/** Weiß, Amber und UV einzeln, wenn die Geräte solche Kanäle haben. */
function whiteExtras(ids, chosen, list, head = null) {
  const extras = [['white', 'Weiß'], ['amber', 'Amber'], ['uv', 'UV']].map(([type, label]) => {
    const fits = (c) => c.type === type && (head === null || (c.head || 0) === head);
    const owner = chosen.find((d) => d.channels.some(fits));
    if (!owner) return null;
    const keys = [...new Set(chosen.flatMap((d) => d.channels.filter(fits).map((c) => c.key)))];
    return slider(label, { format: percent }, () => valuesOf(owner.id)[keys.find((k) => k in valuesOf(owner.id))],
      (v) => keys.forEach((k) => send('ch' + k, 'channel', { devices: ids, key: k, value: v })), list);
  }).filter(Boolean);
  if (!extras.length) return null;
  return h('details', { class: 'more' }, h('summary', {}, 'Weiß, Amber und UV einzeln'), ...extras);
}

function fxButton(effect, label, title, on, onclick, preview) {
  const pv = h('i', { class: 'pv' });
  if (preview) pv.style.background = preview;
  return h('button', { type: 'button', class: `fx fx-${effect}` + (on ? ' on' : ''), title, 'aria-pressed': on, onclick },
    pv, h('span', {}, label));
}

/** Farbeffekt aus dem Baukasten starten (die Schritte werden mitgenommen). */
function customFx(entry) {
  const total = entry.steps.reduce((sum, st) => sum + st.hold + st.fade, 0);
  return { effect: 'steps', steps: entry.steps, custom: entry.id, label: entry.name, period: round(Math.max(0.5, total), 2),
    spread: entry.spread ?? 0, direction: entry.direction || 'forward', segments: true, brightness: 255, colors: [] };
}

function moveButton(id, label, on, onclick) {
  return h('button', { type: 'button', class: 'fx' + (on ? ' on' : ''), 'aria-pressed': on, onclick },
    icon(id, 30), h('span', {}, label));
}

function colorFx(ids) {
  return reactive(() => {
    const p = fxView('color', ids);
    if (p) return `${p.effect}|${p.custom || ''}|${p.direction}|${JSON.stringify(p.colors)}|${S.rev}`;
    return (touchedBy('color', ids) ? 'part' : 'off') + S.rev;
  }, (local) => {
    const run = fxRun('color', ids);
    const p = fxView('color', ids);
    const active = p ? (p.effect === 'steps' ? 'custom:' + p.custom : p.effect) : touchedBy('color', ids) ? null : 'off';
    const parts = [h('div', { class: 'fxbuttons' },
      fxButton('off', 'Aus', 'Effekt beenden, die Farben bleiben stehen', active === 'off', () => startFx('color', ids, null)),
      Object.entries(EFFECTS).map(([effect, label]) => fxButton(effect, label, EFFECT_HINTS[effect], active === effect, () => {
        if (active === effect) return;
        const old = runProgram(run);
        const base = FX_DEFAULTS[effect];
        const colors = old && old.colors && old.colors.length ? old.colors : base.colors;
        startFx('color', ids, { effect, period: base.period, spread: base.spread, segments: true, brightness: 255, colors }, run);
      })),
      S.colorfx.map((entry) => fxButton('steps', entry.name, 'Eigener Effekt', active === 'custom:' + entry.id, () => {
        if (active === 'custom:' + entry.id) return;
        startFx('color', ids, customFx(entry), run);
      }, stepsGradient(entry.steps))),
      h('button', { type: 'button', class: 'fx fx-new', title: 'Eigenen Farbeffekt bauen', onclick: () => colorfxDialog(null, ids) },
        h('i', { class: 'pv' }, '+'), h('span', {}, 'Eigener …')))];
    if (active === null) parts.push(hint('Ein Teil der gewählten Lichter läuft schon in einem Effekt. Wähle einen Effekt für alle oder „Aus“.'));
    if (p) {
      const view = () => fxView('color', ids);
      parts.push(
        slider('Tempo', { min: 0, max: 100, format: (v) => duration(toPeriod(v, COLOR_SPEED)) },
          () => view() && toSpeed(view().period, COLOR_SPEED),
          (v) => updateFx('color', ids, { period: round(toPeriod(v, COLOR_SPEED), 2) }), local),
        slider('Verteilung', { min: 0, max: 100, step: 5, format: (v) => (Number(v) === 0 ? 'gleich' : v + ' %') },
          () => view() && Math.round(view().spread * 100), (v) => updateFx('color', ids, { spread: v / 100 }), local),
        segmentCount(ids) > 1 ? field('Richtung', segmentedChoice(DIRECTIONS, p.direction || 'forward',
          (v) => { updateFx('color', ids, { direction: v }); runUpdaters(); })) : null,
        hint('Tempo: nach rechts schneller, die Zahl ist die Dauer einer Runde. Verteilung: bei „gleich“ zeigen alle Lichter dieselbe Farbe, mehr Prozent verteilt die Farben wie eine Welle.'));
      const entry = p.effect === 'steps' && S.colorfx.find((e) => e.id === p.custom);
      if (entry) parts.push(h('div', { class: 'row' }, button('Effekt bearbeiten', () => colorfxDialog(entry, ids), 'small')));
      else if (p.effect !== 'rainbow' && p.effect !== 'steps') parts.push(effectColors(ids, p));
    }
    return parts;
  });
}

/** Wie viele Lichter ein Effekt auf diesen Geräten durchläuft (LED-Bars zählen je Segment). */
function segmentCount(ids) {
  return ids.map(device).filter((d) => d && hasColor(d))
    .reduce((sum, d) => sum + new Set(d.channels.filter((c) => COLOR_CHANNELS.includes(c.type)).map((c) => c.head || 0)).size, 0);
}

/** RGB einer Lichtfarbe für die Vorschau. */
function colorRgb(c) {
  const css = colorCss(c);
  if (css.startsWith('#')) return [1, 3, 5].map((i) => parseInt(css.slice(i, i + 2), 16));
  return css.slice(4, -1).split(',').map(Number);
}

/** Wie step_colors im Controller: Farbe an einer Stelle der Runde als [von, nach, Anteil]. */
function stepAt(steps, phase) {
  const total = steps.reduce((sum, st) => sum + st.hold + st.fade, 0);
  let pos = (((phase % 1) + 1) % 1) * total;
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    if (pos < st.hold) return [st.color, st.color, 0];
    pos -= st.hold;
    if (pos < st.fade) return [st.color, steps[(i + 1) % steps.length].color, pos / st.fade];
    pos -= st.fade;
  }
  return [steps[0].color, steps[0].color, 0];
}

const DIRECTIONS = [['forward', 'Vorwärts'], ['backward', 'Rückwärts'], ['bounce', 'Hin und her']];

function segmentedChoice(options, value, onchange) {
  return h('div', { class: 'segmented', role: 'group' }, options.map(([v, label]) =>
    h('button', { type: 'button', class: v === value ? 'active' : '', 'aria-pressed': v === value, onclick: () => onchange(v) }, label)));
}

/** Vorlagen für den Baukasten; n = Anzahl der Lichter, c und d = die gewählten Farben. */
const FX_TEMPLATES = [
  ['Lauflicht', 'Ein Licht wandert über alle', (n, c) => ({
    steps: [{ color: c, hold: 1, fade: 0 }, { color: {}, hold: Math.max(1, n - 1), fade: 0 }], spread: 1, direction: 'forward' })],
  ['Hin und her', 'Ein Licht läuft hin und zurück', (n, c) => ({
    steps: [{ color: c, hold: 1, fade: 0 }, { color: {}, hold: Math.max(1, n - 1), fade: 0 }], spread: 1, direction: 'bounce' })],
  ['Mit Schweif', 'Lauflicht, das weich nachglüht', (n, c) => ({
    steps: [{ color: c, hold: 0.5, fade: 1.5 }, { color: {}, hold: Math.max(0.5, n - 2), fade: 0 }], spread: 1, direction: 'forward' })],
  ['Zwei Farben', 'Zwei Lichter jagen sich', (n, c, d) => ({
    steps: [{ color: c, hold: 1, fade: 0 }, { color: {}, hold: Math.max(0.5, n / 2 - 1), fade: 0 },
      { color: d, hold: 1, fade: 0 }, { color: {}, hold: Math.max(0.5, n / 2 - 1), fade: 0 }], spread: 1, direction: 'forward' })],
  ['Blinken', 'Alle gleichzeitig an und aus', (n, c) => ({
    steps: [{ color: c, hold: 0.5, fade: 0 }, { color: {}, hold: 0.5, fade: 0 }], spread: 0, direction: 'forward' })],
  ['Farbwelle', 'Farben fließen weich durch', (n, c, d) => ({
    steps: [{ color: c, hold: 0.5, fade: 1.5 }, { color: d, hold: 0.5, fade: 1.5 }], spread: 1, direction: 'forward' })],
];

const LENGTH = [0.05, 30]; // Länge eines Schritts: Regler logarithmisch
const toLength = (v) => round(LENGTH[0] * (LENGTH[1] / LENGTH[0]) ** (v / 100), 2);
const fromLength = (s) => Math.round((100 * Math.log(Math.max(LENGTH[0], s) / LENGTH[0])) / Math.log(LENGTH[1] / LENGTH[0]));
const seconds = (v) => (v < 1 ? `${Math.round(v * 100) / 100} s`.replace('.', ',') : duration(v));

/** Baukasten: einen eigenen Farbeffekt zusammenstellen, mit Vorlagen und bewegter Vorschau. */
function colorfxDialog(entry, ids) {
  const draft = entry ? structuredCopy(entry) : {
    name: '', spread: 1, direction: 'forward',
    steps: [{ color: colorNamed('Rot'), hold: 1, fade: 0 }, { color: {}, hold: 3, fade: 0 }],
  };
  draft.spread = draft.spread ?? 0;
  draft.direction = draft.direction || 'forward';
  const count = Math.max(1, Math.min(48, segmentCount(ids) || ids.length || 8));
  let sel = 0;
  const body = h('div');
  const dots = Array.from({ length: count }, () => h('i', { class: 'dot' }));
  const preview = h('div', { class: 'fxpreview' }, dots);
  const timeline = h('div', { class: 'timeline' });
  const total = () => draft.steps.reduce((sum, st) => sum + Number(st.hold) + Number(st.fade), 0);
  const info = h('div', { class: 'hint' });
  const updateInfo = () => {
    const lit = draft.spread > 0 && count > 1
      ? ` · ${count} Lichter, ${draft.direction === 'bounce' ? 'hin und her' : draft.direction === 'backward' ? 'rückwärts' : 'vorwärts'}` : '';
    info.textContent = `Eine Runde dauert ${seconds(total())}${lit}.`;
  };
  const drawTimeline = () => {
    const sum = total() || 1;
    timeline.replaceChildren(...draft.steps.map((st, i) => {
      const next = draft.steps[(i + 1) % draft.steps.length];
      const part = h('button', { type: 'button', class: 'seg' + (i === sel ? ' on' : ''), title: `Schritt ${i + 1}`,
        onclick: () => { sel = i; draw(); } });
      part.style.flexGrow = Math.max(0.02, (st.hold + st.fade) / sum);
      const a = colorCss(st.color);
      const b = colorCss(next.color);
      const holdPart = (st.hold / ((st.hold + st.fade) || 1)) * 100;
      part.style.background = st.fade ? `linear-gradient(90deg, ${a} ${holdPart}%, ${b} 100%)` : a;
      part.append(h('span', {}, i + 1));
      return part;
    }));
    updateInfo();
  };
  const applyTemplate = (make) => {
    const colors = draft.steps.map((st) => st.color).filter((c) => !sameColor(c, {}));
    const c = colors[0] || colorNamed('Rot');
    const d = colors.find((x) => !sameColor(x, c)) || colorNamed('Blau');
    Object.assign(draft, make(count, c, d));
    sel = 0;
    draw();
  };
  const draw = () => {
    sel = Math.min(sel, draft.steps.length - 1);
    const st = draft.steps[sel];
    const custom = !STEP_COLORS.some(([, , v]) => sameColor(v, st.color));
    drawTimeline();
    body.replaceChildren(
      field('Name', textInput(draft, 'name', { placeholder: 'z. B. Lauflicht rot' })),
      h('h2', {}, 'Vorlage'),
      h('div', { class: 'templates' }, FX_TEMPLATES.map(([label, title, make]) =>
        h('button', { type: 'button', class: 'small', title, onclick: () => applyTemplate(make) }, label))),
      h('h2', {}, 'Vorschau'),
      preview,
      hint(count > 1 ? `So läuft es über deine ${count} Lichter.` : 'So sieht es aus.'),
      count > 1 ? field('Richtung', segmentedChoice(DIRECTIONS, draft.direction, (v) => { draft.direction = v; draw(); })) : null,
      count > 1 ? slider('Verteilung', { min: 0, max: 100, step: 5, format: (v) => (Number(v) === 0 ? 'alle gleich' : v + ' %') },
        () => Math.round(draft.spread * 100), (v) => { draft.spread = v / 100; updateInfo(); }, null) : null,
      count > 1 ? hint('Verteilung 100 % lässt den Effekt einmal über alle Lichter laufen, „alle gleich“ zeigt überall dasselbe.') : null,
      h('h2', {}, 'Schritte'),
      hint('Jeder Abschnitt ist ein Schritt, seine Breite ist seine Dauer. Tippe einen an, um ihn zu ändern.'),
      timeline,
      info,
      h('div', { class: 'card stepedit' },
        h('div', { class: 'row' }, h('strong', { class: 'grow' }, `Schritt ${sel + 1} von ${draft.steps.length}`),
          h('span', { class: 'moves' },
            h('button', { type: 'button', class: 'small', disabled: sel === 0, 'aria-label': 'nach vorn', title: 'nach vorn',
              onclick: () => { [draft.steps[sel - 1], draft.steps[sel]] = [draft.steps[sel], draft.steps[sel - 1]]; sel -= 1; draw(); } }, '←'),
            h('button', { type: 'button', class: 'small', disabled: sel === draft.steps.length - 1, 'aria-label': 'nach hinten', title: 'nach hinten',
              onclick: () => { [draft.steps[sel + 1], draft.steps[sel]] = [draft.steps[sel], draft.steps[sel + 1]]; sel += 1; draw(); } }, '→'),
            h('button', { type: 'button', class: 'small', disabled: draft.steps.length >= 32, title: 'Schritt verdoppeln',
              onclick: () => { draft.steps.splice(sel + 1, 0, structuredCopy(st)); sel += 1; draw(); } }, 'Verdoppeln'),
            h('button', { type: 'button', class: 'small', disabled: draft.steps.length === 1, 'aria-label': 'Schritt löschen', title: 'Schritt löschen',
              onclick: () => { draft.steps.splice(sel, 1); draw(); } }, '✕'))),
        h('div', { class: 'swatches small' }, STEP_COLORS.map(([name, css, value]) =>
          swatch(name, css, sameColor(st.color, value), () => { st.color = value; draw(); })),
        h('label', { class: 'swatch custom' + (custom ? ' on' : ''), title: 'Eigene Farbe wählen' },
          h('input', { type: 'color', value: custom ? colorCss(st.color) : '#ff8800', 'aria-label': 'Eigene Farbe',
            onchange: (e) => { st.color = hexColor(e.target.value); draw(); } }),
          h('span', { class: 'label' }, 'Eigene'))),
        slider('Dauer', { min: 0, max: 100, format: (v) => seconds(toLength(v)) }, () => fromLength(st.hold + st.fade),
          (v) => {
            const length = toLength(v);
            const soft = st.fade > 0 ? st.fade / (st.hold + st.fade) : 0;
            st.fade = round(length * soft, 2);
            st.hold = round(length - st.fade, 2);
            drawTimeline();
          }, null),
        field('Zum nächsten', segmentedChoice([['hard', 'hart umschalten'], ['soft', 'weich überblenden']], st.fade > 0 ? 'soft' : 'hard', (v) => {
          const length = st.hold + st.fade;
          st.fade = v === 'soft' ? round(length * 0.75, 2) : 0;
          st.hold = round(length - st.fade, 2);
          draw();
        })),
        st.fade > 0 ? slider('Davon blenden', { min: 5, max: 100, step: 5, format: (v) => v + ' %' },
          () => Math.round((st.fade / (st.hold + st.fade)) * 100), (v) => {
            const length = st.hold + st.fade;
            st.fade = round((length * v) / 100, 2);
            st.hold = round(length - st.fade, 2);
            drawTimeline();
          }, null) : null),
      h('div', { class: 'row' }, button('+ Schritt', () => {
        if (draft.steps.length >= 32) return;
        draft.steps.splice(sel + 1, 0, { color: colorNamed('Kaltweiß'), hold: st.hold + st.fade, fade: 0 });
        sel += 1;
        draw();
      })));
  };
  draw();
  const start = performance.now();
  const animate = () => {
    if (!$('#dialog').open || !preview.isConnected) return;
    const length = total();
    if (length > 0) {
      const t = (performance.now() - start) / 1000 / length;
      const mirrored = draft.direction === 'backward' || (draft.direction === 'bounce' && Math.floor(t) % 2 === 1);
      dots.forEach((dot, n) => {
        const i = mirrored ? count - 1 - n : n;
        const [a, b, f] = stepAt(draft.steps, t - (draft.spread * i) / count);
        const ca = colorRgb(a);
        const cb = colorRgb(b);
        const rgb = ca.map((x, k) => Math.round(x + (cb[k] - x) * f));
        dot.style.background = `rgb(${rgb.join(',')})`;
        dot.style.boxShadow = rgb.some((x) => x > 30) ? `0 0 10px rgba(${rgb.join(',')},.7)` : 'none';
      });
    }
    requestAnimationFrame(animate);
  };
  requestAnimationFrame(animate);
  const save = async (startNow) => {
    const steps = draft.steps.map((x) => ({ color: x.color, hold: Number(x.hold), fade: Number(x.fade) }));
    const result = await act('colorfx.save', { colorfx: { id: draft.id, name: draft.name, steps, spread: draft.spread, direction: draft.direction } });
    if (!result) return;
    const saved = S.colorfx.find((e) => e.id === result.id) || { id: result.id, name: draft.name, steps, spread: draft.spread, direction: draft.direction };
    const run = fxRun('color', ids);
    const p = runProgram(run);
    if (startNow || (p && p.effect === 'steps' && p.custom === saved.id)) await startFx('color', ids, customFx(saved), run);
    closeDialog();
  };
  openDialog(entry ? 'Eigenen Effekt ändern' : 'Eigener Farbeffekt', [body], [
    entry ? confirmButton('Löschen', () => submit('colorfx.delete', { id: entry.id })) : null,
    button('Speichern', () => save(false)),
    button('Speichern & Start', () => save(true), 'primary'),
  ].filter(Boolean));
}

function effectColors(ids, p) {
  const same = (a, b) => ['r', 'g', 'b', 'w', 'a', 'uv'].every((k) => (a[k] || 0) === (b[k] || 0));
  return h('div', { class: 'fxcolors' },
    h('div', { class: 'label' }, 'Farben im Effekt – antippen zum An- und Abwählen'),
    h('div', { class: 'swatches small' }, COLORS.map(([name, css, value]) => {
      const on = p.colors.some((c) => same(c, value));
      return swatch(name, css, on, () => {
        const next = on ? p.colors.filter((c) => !same(c, value)) : [...p.colors, value];
        if (!next.length) { toast('Mindestens eine Farbe muss bleiben'); return; }
        updateFx('color', ids, { colors: next });
        runUpdaters();
      });
    })));
}

function moveFx(ids) {
  return reactive(() => {
    const p = fxView('move', ids);
    if (p) return `${moveId(p)}|${p.mirror}`;
    return touchedBy('move', ids) ? 'part' : 'off';
  }, (local) => {
    const run = fxRun('move', ids);
    const p = fxView('move', ids);
    const active = p ? moveId(p) : touchedBy('move', ids) ? null : 'off';
    const parts = [h('div', { class: 'fxbuttons' },
      moveButton('off', 'Aus', active === 'off', () => startFx('move', ids, null)),
      MOVES.map(([id, label, preset]) => moveButton(id, label, active === id, () => {
        if (id === 'points') { waypointDialog(ids); return; }
        if (active === id) return;
        const old = runProgram(run);
        const keep = old && old.shape !== 'points'
          ? { period: old.period, panSize: old.panSize, tiltSize: old.tiltSize, phase: old.phase, mirror: old.mirror } : {};
        startFx('move', ids, { period: 12, panSize: 90, tiltSize: 40, phase: 0, mirror: false, waypoints: [], ...keep, ...preset }, run);
      })))];
    if (active === null) parts.push(hint('Ein Teil der Köpfe bewegt sich schon. Wähle eine Bewegung für alle oder „Aus“.'));
    if (p) {
      const view = () => fxView('move', ids);
      const deg = (v) => v + '°';
      parts.push(slider('Tempo', { min: 0, max: 100, format: (v) => duration(toPeriod(v, MOVE_SPEED)) },
        () => view() && toSpeed(view().period, MOVE_SPEED),
        (v) => updateFx('move', ids, { period: round(toPeriod(v, MOVE_SPEED), 2) }), local));
      if (p.shape !== 'points' && moveId(p) !== 'tilt') {
        parts.push(slider('Breite', { max: 360, step: 5, format: deg }, () => view() && view().panSize,
          (v) => updateFx('move', ids, { panSize: v }), local));
      }
      if (p.shape !== 'points' && moveId(p) !== 'pan') {
        parts.push(slider('Höhe', { max: 180, step: 5, format: deg }, () => view() && view().tiltSize,
          (v) => updateFx('move', ids, { tiltSize: v }), local));
      }
      if (ids.length > 1) {
        parts.push(slider('Versatz', { max: 360, step: 15, format: (v) => (Number(v) === 0 ? 'gleich' : v + '°') },
          () => view() && view().phase, (v) => updateFx('move', ids, { phase: v }), local));
        if (p.shape !== 'points') {
          parts.push(checkbox('Gegenläufig: jeder zweite Kopf spiegelt die Bewegung', p.mirror,
            (on) => { updateFx('move', ids, { mirror: on }); runUpdaters(); }));
        }
      }
      if (p.shape === 'points') parts.push(h('div', { class: 'row' }, button('Wegpunkte ändern', () => waypointDialog(ids), 'small')));
      parts.push(hint('Tempo: nach rechts schneller, die Zahl ist die Dauer einer Runde.'
        + (ids.length > 1 ? ' Versatz: bei „gleich“ bewegen sich alle Köpfe gleich, sonst nacheinander.' : '')));
    }
    return parts;
  });
}

function waypointDialog(ids) {
  const key = selKey();
  const old = runProgram(fxRun('move', ids));
  const draft = {
    waypoints: structuredCopy(old && old.shape === 'points' ? old.waypoints : S.waypoints[key] || []),
    period: old ? old.period : 12,
  };
  const body = h('div');
  const describePoint = (point) => Object.entries(point).map(([id, pos]) => {
    const d = device(id);
    return d ? `${d.name}: ${Math.round(pos.pan * d.panRange)}° / ${Math.round(pos.tilt * d.tiltRange)}°` : '';
  }).filter(Boolean).join(' · ');
  const draw = () => {
    dialogUpdaters = [];
    body.replaceChildren(...[
      hint('Richte die Köpfe mit dem Feld aus und tippe „Punkt merken“. Danach fahren sie die Punkte der Reihe nach in Schleife ab.'),
      positionControl(() => ids, dialogUpdaters),
      h('div', { class: 'row' }, button('+ Punkt merken', async () => {
        const result = await api('positions', { devices: ids });
        if (result) { draft.waypoints.push(result.positions); draw(); }
      }, 'primary')),
      ...draft.waypoints.map((point, i) => h('div', { class: 'row waypoint' },
        h('span', { class: 'num' }, i + 1),
        h('span', { class: 'grow hint' }, describePoint(point)),
        button('anfahren', () => Object.entries(point).forEach(([id, pos]) =>
          api('position', { devices: [id], pan: pos.pan, tilt: pos.tilt })), 'small'),
        button('✕', () => { draft.waypoints.splice(i, 1); draw(); }, 'small'))),
      draft.waypoints.length < 2 ? hint('Es braucht mindestens zwei Punkte.') : null,
      formSlider('Tempo', draft, 'period', { min: 2, max: 120, format: (v) => 'eine Runde ' + duration(v) }),
    ].filter(Boolean));
  };
  draw();
  openDialog('Eigene Bewegung', [body], [button('Starten', async () => {
    if (draft.waypoints.length < 2) { toast('Bitte mindestens zwei Punkte merken', true); return; }
    const result = await act('fx', {
      key, slot: 'move', devices: ids,
      program: { shape: 'points', period: draft.period, waypoints: draft.waypoints, phase: 0, panSize: 0, tiltSize: 0, angle: 0, mirror: false },
    });
    if (result) closeDialog();
  }, 'primary')]);
}

function channelDetails(chosen) {
  const first = chosen[0];
  const ids = chosen.map((d) => d.id);
  const channels = first.channels.map((c, i) => {
    const rangeAt = (v) => (c.ranges || []).find(([low, high]) => v >= low && v <= high);
    const set = (v) => send('ch' + c.key, 'channel', { devices: ids, key: c.key, value: v });
    const control = slider(`${i + 1} · ${c.name}`,
      { format: (v) => { const r = rangeAt(Number(v)); return r ? `${v} ${r[2]}` : v; } },
      () => valuesOf(first.id)[c.key], set);
    if (!c.ranges) return control;
    const jump = select([['', 'Funktion wählen …'], ...c.ranges.map(([low, , label]) => [low, label])], '',
      (v) => { if (v !== '') set(Number(v)); });
    return h('div', {}, control, h('div', { class: 'row' }, jump));
  });
  const details = h('details', { class: 'more', open: channelsOpen ? '' : undefined },
    h('summary', {}, 'Profi: einzelne DMX-Kanäle'),
    hint(`Kanäle von ${first.name}` + (chosen.length > 1 ? ' – Änderungen gelten für alle gewählten Geräte mit diesem Kanal.' : '.')),
    ...channels);
  details.addEventListener('toggle', () => { channelsOpen = details.open; });
  return details;
}

function sectionFlash() {
  const items = [['white', 'Hell', 'Alle Lichter weiß und voll'], ['strobe', 'Strobe', 'Alle Lichter blitzen'],
    ['black', 'Dunkel', 'Alle Lichter aus']];
  if (hazers().length) items.push(['haze', 'Nebel', 'Hazer auf voll']);
  return h('section', { class: 'sec flash-sec' },
    h('h2', {}, 'Gedrückt halten'),
    hint('Wirkt nur, solange du den Knopf festhältst.'),
    h('div', { class: 'flashes' }, items.map(([kind, label, title]) => flashButton(kind, label, title))));
}

function flashButton(kind, label, title) {
  const el = h('button', { type: 'button', class: 'flash flash-' + kind, title }, label);
  let timer = null;
  const off = () => {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
    flashOffs.delete(off);
    el.classList.remove('held');
    api('flash', { kind, on: false });
  };
  const on = (event) => {
    event.preventDefault();
    if (timer) return;
    el.classList.add('held');
    api('flash', { kind, on: true });
    timer = setInterval(() => api('flash', { kind, on: true }), 5000);
    flashOffs.add(off);
  };
  el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); on(e); });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(name, off);
  el.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) on(e); });
  el.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') off(); });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  return el;
}

function panelHazer() {
  const config = { ...S.settings.hazer };
  const status = h('div', { class: 'bigstate' });
  const toggle = h('button', { type: 'button' });
  const update = () => {
    status.textContent = 'Nebel: ' + hazerState();
    status.classList.toggle('on', L.hazer.output > 0);
    toggle.textContent = L.hazer.intervalOn ? 'Intervall stoppen' : 'Intervall starten';
    toggle.className = L.hazer.intervalOn ? 'active' : 'primary';
  };
  toggle.addEventListener('click', () => act('hazer.interval', { on: !L.hazer.intervalOn, ...config }));
  update();
  updaters.push(update);
  const commit = () => { if (L.hazer.intervalOn) act('hazer.interval', { on: true, ...config }); };
  const auto = S.settings.hazerAutoOff;
  return h('section', { class: 'sec panel' },
    h('div', { class: 'paneltitle' }, h('h2', {}, 'Nebel')),
    status,
    block('Nebelstoß', 'Einmal Nebel für ein paar Sekunden.',
      h('div', { class: 'row' }, [5, 10, 20, 30].map((s) => button(`${s} s`, () => act('hazer.burst', { seconds: s, level: 255 }))))),
    block('Intervall', 'Nebelt regelmäßig von selbst, zum Beispiel alle 5 Minuten für 10 Sekunden.',
      slider('Alle', { min: 30, max: 1800, step: 30, format: duration, commit }, () => config.every, (v) => { config.every = v; }, null),
      slider('Für', { min: 1, max: 120, format: duration, commit }, () => config.duration, (v) => { config.duration = v; }, null),
      slider('Menge', { format: percent, commit }, () => config.level, (v) => { config.level = v; }, null),
      h('div', { class: 'row' }, toggle)),
    block('Dauernd', 'Nebelt ohne Pause mit dieser Menge.',
      slider('Menge', { format: percent }, () => L.hazer.level, (v) => send('haze', 'hazer.level', { level: v }))),
    h('div', { class: 'row' }, button('Nebel aus', () => act('hazer.stop'), 'warn')),
    hint((auto ? `Schaltet sich nach ${duration(auto * 60)} selbst ab. ` : 'Das automatische Abschalten ist aus. ')
      + 'Der Hazer braucht nach dem Einschalten etwa 2 Minuten zum Aufheizen. Bitte nicht unbeaufsichtigt laufen lassen.'));
}

/* ------------------------------------------------------------ Dialoge */

function openDialog(title, body, actions) {
  const dialog = $('#dialog');
  dialog.replaceChildren(h('h3', {}, title), ...body,
    h('div', { class: 'actions' }, button('Abbrechen', closeDialog), ...actions));
  if (!dialog.open) dialog.showModal();
}

function closeDialog() {
  $('#dialog').close();
}

async function submit(action, payload) {
  const result = await act(action, payload);
  if (result) closeDialog();
  return result;
}

function sceneDialog(scene) {
  const ids = scene ? [...scene.devices] : lights().map((d) => d.id);
  const draft = { name: scene ? scene.name : '', fade: scene ? scene.fade : 2, overwrite: !scene };
  const save = () => submit('scene.save', {
    id: scene && scene.id, name: draft.name, fade: draft.fade, devices: draft.overwrite ? ids : [],
  });
  openDialog(scene ? 'Stimmung ändern' : 'Stimmung speichern', [
    scene ? null : hint('Speichert Farben, Helligkeit, Positionen und laufende Effekte so, wie sie gerade sind.'),
    field('Name', textInput(draft, 'name', { placeholder: 'z. B. Gemütlich' })),
    field('Überblenden', h('div', { class: 'row inline' }, numberInput(draft, 'fade', 0, 600, 0.5), 'Sekunden beim Abrufen')),
    scene ? checkbox('Mit dem Licht von jetzt überschreiben', false, (on) => { draft.overwrite = on; }) : null,
    h('details', { class: 'more' },
      h('summary', {}, scene ? `Enthaltene Geräte (${ids.length})` : 'Nur bestimmte Geräte speichern'),
      scene ? hint('Gilt beim Überschreiben.') : null,
      devicePicker(lights(), ids)),
  ].filter(Boolean), [
    scene ? confirmButton('Löschen', () => submit('scene.delete', { id: scene.id })) : null,
    button('Speichern', save, 'primary'),
  ].filter(Boolean));
}

/* ------------------------------------------------------------ Raum (3D) */

let stageView = null;
let stageMode = 'control'; // control: Lichter wählen und steuern, build: Geräte platzieren
let stageTool = null; // aim: Köpfe auf einen Punkt richten, points: Wegpunkte setzen
let stageEdit = null; // Raum und Plätze, wie gerade bearbeitet
let stageRev = null;
let stageDirty = false;
let stagePick = null; // beim Aufbauen gewähltes Gerät
let lastAim = null;
const aimPoints = [];
const stageOpts = { period: 12 };
const clampTo = (v, low, high) => Math.min(high, Math.max(low, v));

/** Vorschlag für Geräte, die noch keinen Platz haben: PARs vorne oben, Bars hinten am Boden. */
function defaultPlace(d, index, count, room) {
  const { width: W, depth: D, height: H } = room;
  const spread = (width) => round(count <= 1 ? 0 : -width / 2 + (width * index) / (count - 1), 2);
  if (isMover(d)) return { x: spread(W * 0.5), z: round(-D * 0.15, 2), y: 0, yaw: 180, tilt: 0, hang: false, beam: 15 };
  switch (d.kind) {
    case 'par': return { x: spread(W * 0.7), z: round(D * 0.15, 2), y: round(Math.min(H - 0.4, 3.2), 2), yaw: 0, tilt: 40, hang: true, beam: 25 };
    case 'bar': return { x: spread(W * 0.6), z: round(-D / 2 + 0.5, 2), y: 0, yaw: 0, tilt: 165, hang: false, beam: 30 };
    case 'hazer': return { x: round(W / 2 - 0.8, 2), z: round(-D / 2 + 0.6, 2), y: 0, yaw: 270, tilt: 90, hang: false, beam: 40 };
    default: return { x: spread(W * 0.4), z: 0, y: 0, yaw: 0, tilt: 135, hang: false, beam: 25 };
  }
}

function fillPlaces(stage) {
  const counts = {};
  const index = {};
  S.devices.forEach((d) => { counts[d.kind] = (counts[d.kind] || 0) + 1; });
  S.devices.forEach((d) => {
    const i = index[d.kind] || 0;
    index[d.kind] = i + 1;
    if (!stage.places[d.id]) stage.places[d.id] = defaultPlace(d, i, counts[d.kind], stage.room);
  });
  return stage;
}

function stageData() {
  if (!stageEdit || (!stageDirty && stageRev !== S.rev)) {
    stageEdit = structuredCopy(S.stage);
    stageRev = S.rev;
  }
  return fillPlaces(stageEdit);
}

function saveStage() {
  stageDirty = false;
  send('stage', 'stage.save', { stage: stageEdit });
}

function stageSelection() {
  if (stageMode === 'build') return new Set(stagePick ? [stagePick] : []);
  return new Set(groupKey === 'hazer' ? hazers().map((d) => d.id) : picked);
}

function pushStage() {
  if (!stageView) return;
  const data = stageData();
  stageView.setScene({
    room: data.room, mode: stageMode, selected: stageSelection(),
    labels: stageMode === 'build' ? 'all' : 'selected',
    fixtures: S.devices.map((d) => ({
      id: d.id, kind: d.kind, name: d.name, place: data.places[d.id], mover: isMover(d),
      panRange: d.panRange, tiltRange: d.tiltRange,
    })),
    markers: stageMode === 'build' ? [] : [...aimPoints, ...(stageTool === 'aim' && lastAim ? [lastAim] : [])],
    path: stageMode === 'build' ? [] : aimPoints,
  });
  const names = [...stageSelection()].map(device).filter(Boolean).map((d) => d.name);
  const chosen = names.length > 3 ? `${names.length} Geräte` : names.join(', ');
  stageView.setInfo(stageMode === 'build' ? (chosen ? `Gewählt: ${chosen}` : 'Aufbauen: Gerät antippen und ziehen')
    : stageTool === 'aim' ? 'Zielen: Tippe auf Boden, Wand oder Decke'
      : stageTool === 'points' ? `Punkte setzen: ${aimPoints.length} gesetzt`
        : chosen ? `Ausgewählt: ${chosen}` : '');
}

function liveToStage() {
  if (stageView) stageView.setLive(L.preview, L.hazer.output, L.flash.includes('strobe'));
}

/** Pan und Tilt, damit dieser Kopf auf den Punkt zeigt; nahe an „current“ oder der jetzigen Stellung. */
function aimFor(d, point, current) {
  const now = current || L.preview[d.id] || {};
  return Stage3D.aim(stageData().places[d.id], point, d.panRange, d.tiltRange,
    { pan: now.pan ?? 0.5, tilt: now.tilt ?? 0.5 });
}

function selectedMovers() {
  return targetIds().map(device).filter((d) => d && isMover(d));
}

function stageAim(point) {
  const movers = selectedMovers();
  if (!movers.length) { toast('Wähle zuerst mindestens einen Moving Head aus'); return; }
  if (stageTool === 'aim') lastAim = point;
  else aimPoints.push(point.map((v) => round(v, 2)));
  const far = [];
  for (const d of movers) {
    const pos = aimFor(d, point);
    if (!pos.reach) far.push(d.name);
    send('aim' + d.id, 'position', { devices: [d.id], pan: pos.pan, tilt: pos.tilt });
  }
  if (far.length) toast(`${far.join(', ')} ${far.length === 1 ? 'kommt' : 'kommen'} nicht ganz bis zu diesem Punkt`);
  if (stageTool === 'points') render(); else pushStage();
}

/** Die Punkte im Raum als Wegpunkte (Pan/Tilt je Kopf), ohne unnötige Umdrehungen. */
function pointsWaypoints(movers) {
  const before = {};
  return aimPoints.map((point) => Object.fromEntries(movers.map((d) => {
    const pos = aimFor(d, point, before[d.id]);
    before[d.id] = pos;
    return [d.id, { pan: round(pos.pan, 4), tilt: round(pos.tilt, 4) }];
  })));
}

async function startPoints(movers) {
  stageTool = null;
  await act('fx', {
    key: selKey(), slot: 'move', devices: movers.map((d) => d.id),
    program: { shape: 'points', period: stageOpts.period, waypoints: pointsWaypoints(movers), phase: 0, panSize: 0, tiltSize: 0, angle: 0, mirror: false },
  });
  render();
}

function savePoints(movers) {
  stageTool = null;
  programDialog({
    kind: 'move', name: '', shape: 'points', period: stageOpts.period, panSize: 90, tiltSize: 45, angle: 0, phase: 0,
    mirror: false, waypoints: pointsWaypoints(movers), devices: movers.map((d) => d.id),
  });
}

function stageTap(hit) {
  if (stageMode === 'build') { stagePick = hit.device || null; render(); return; }
  if (stageTool) { if (hit.point) stageAim(hit.point); return; }
  if (!hit.device) {
    if (picked.size || groupKey === 'hazer') { picked.clear(); groupKey = 'all'; render(); }
    return;
  }
  const d = device(hit.device);
  if (d.kind === 'hazer') {
    groupKey = groupKey === 'hazer' ? 'all' : 'hazer';
    picked.clear();
  } else {
    groupKey = 'all';
    if (!picked.delete(d.id)) picked.add(d.id);
  }
  render();
}

function stageDrag(id, x, z, done) {
  const data = stageData();
  const place = data.places[id];
  place.x = round(clampTo(x, -data.room.width / 2, data.room.width / 2), 2);
  place.z = round(clampTo(z, -data.room.depth / 2, data.room.depth / 2), 2);
  stageDirty = true;
  stagePick = id;
  pushStage();
  if (done) { saveStage(); render(); }
}

function viewStage() {
  if (!window.Stage3D) {
    return h('section', { class: 'sec panel' }, h('h2', {}, 'Die 3D-Ansicht konnte nicht geladen werden'),
      hint('Meist läuft der Controller noch mit einem älteren Stand. Starte ihn neu und lade dann diese Seite neu.'));
  }
  if (!stageView) {
    stageView = Stage3D.create();
    stageView.onTap = stageTap;
    stageView.onDrag = stageDrag;
  }
  // Im Raum wählt man Lichter einzeln: eine Gruppe von der Seite „Licht“ wird zur Auswahl
  if (groupKey !== 'all' && groupKey !== 'hazer') {
    if (!picked.size) currentGroup().devices.forEach((id) => picked.add(id));
    groupKey = 'all';
  }
  pushStage();
  liveToStage();
  stageView.start();
  updaters.push(liveToStage);
  const modes = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Modus' },
    [['control', 'Steuern'], ['build', 'Aufbauen']].map(([id, label]) => h('button', {
      type: 'button', class: stageMode === id ? 'active' : '', 'aria-pressed': stageMode === id,
      onclick: () => { stageMode = id; stageTool = null; render(); window.scrollTo(0, 0); },
    }, label)));
  const bar = h('div', { class: 'row stagebar' }, modes, h('span', { class: 'grow' }),
    button('Von oben', () => stageView.topView(), 'small'),
    button('Schräg', () => stageView.resetCamera(), 'small'));
  const touch = window.matchMedia('(pointer: coarse)').matches;
  const camera = touch ? 'Mit einem Finger drehst du die Ansicht, mit zwei Fingern zoomst und verschiebst du sie.'
    : 'Ziehen dreht die Ansicht, das Mausrad zoomt, mit der rechten Maustaste verschiebst du sie.';
  const how = hint(stageMode === 'build'
    ? `Gerät antippen wählt es, ziehen verschiebt es. ${camera}`
    : `Lichter antippen wählt sie aus, freie Fläche antippen hebt die Auswahl auf. ${camera}`
      + (touch ? ' Die Einstellungen stehen unter dem Bild.' : ''));
  return h('div', { class: 'stage' },
    h('div', { class: 'stageview' }, bar, stageView.el, how),
    h('div', { class: 'stageside' }, stageMode === 'build' ? panelBuild() : panelStageControl()));
}

function panelStageControl() {
  const same = (ids) => ids.length === picked.size && ids.every((id) => picked.has(id));
  const quick = h('div', { class: 'card quick' },
    picked.size || groupKey === 'hazer' ? null
      : hint('Tippe im Bild auf Lichter, um sie auszuwählen. Ohne Auswahl gilt alles für alle Lichter.'),
    h('div', { class: 'chips' },
      groups().filter((g) => g.id !== 'all').map((g) => button(g.name, () => {
        groupKey = 'all';
        picked.clear();
        g.devices.forEach((id) => picked.add(id));
        render();
      }, 'chip' + (groupKey !== 'hazer' && same(g.devices) ? ' on' : ''))),
      hazers().length ? button('Nebel', () => { groupKey = 'hazer'; picked.clear(); render(); },
        'chip' + (groupKey === 'hazer' ? ' on' : '')) : null,
      picked.size || groupKey === 'hazer' ? button('Auswahl aufheben', () => { picked.clear(); groupKey = 'all'; render(); }, 'chip') : null));
  return h('div', {}, quick, groupKey === 'hazer' ? panelHazer() : panelLights(stageAimBlocks));
}

function stageAimBlocks(moverIds) {
  const movers = moverIds.map(device);
  const tool = (id, on, off) => button(stageTool === id ? on : off, () => {
    stageTool = stageTool === id ? null : id;
    render();
  }, stageTool === id ? 'active' : '');
  const enough = aimPoints.length >= 2;
  const count = aimPoints.length;
  return [
    block('Im Raum zielen', 'Schalte „Zielen“ ein und tippe im Bild auf Boden, Wand oder Decke. Die Moving Heads leuchten genau dorthin.',
      h('div', { class: 'row' }, tool('aim', 'Zielen ist an (zum Beenden antippen)', 'Zielen'))),
    block('Bewegung aus Punkten', 'Schalte „Punkte setzen“ ein und tippe nacheinander Stellen im Raum an. Die Köpfe fahren sie danach in Schleife ab.',
      h('div', { class: 'row' }, tool('points', 'Punkte setzen ist an', 'Punkte setzen'),
        count ? button('Letzten löschen', () => { aimPoints.pop(); render(); }, 'small') : null,
        count ? button('Alle löschen', () => { aimPoints.splice(0); render(); }, 'small') : null),
      hint(count ? `${count} ${count === 1 ? 'Punkt' : 'Punkte'} gesetzt.${enough ? '' : ' Es braucht mindestens zwei.'}` : 'Noch keine Punkte gesetzt.'),
      formSlider('Tempo', stageOpts, 'period', { min: 2, max: 120, format: duration }),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'primary', disabled: !enough, onclick: () => startPoints(movers) }, 'Bewegung starten'),
        h('button', { type: 'button', disabled: !enough, onclick: () => savePoints(movers) }, 'Als Programm speichern'))),
  ];
}

function panelBuild() {
  const data = stageData();
  const room = data.room;
  const d = stagePick && device(stagePick);
  const place = d && data.places[d.id];
  const change = (fn) => (v) => { fn(v); stageDirty = true; pushStage(); };
  const commit = () => saveStage();
  const meters = (v) => String(round(Number(v), 1)).replace('.', ',') + ' m';
  const degrees = (v) => `${Math.round(v)}°`;
  const fitRoom = () => {
    for (const p of Object.values(data.places)) {
      p.x = clampTo(p.x, -room.width / 2, room.width / 2);
      p.z = clampTo(p.z, -room.depth / 2, room.depth / 2);
      p.y = Math.min(p.y, room.height);
    }
  };
  const field3 = (label, options, get, set) => slider(label, { ...options, commit }, get, change(set), null);
  const parts = [];
  if (d) {
    const mover = isMover(d);
    const mount = (hang, label) => button(label, () => {
      place.hang = hang;
      place.y = hang ? Math.max(place.y, round(Math.min(room.height - 0.3, 3.2), 2)) : 0;
      stageDirty = true;
      saveStage();
      render();
    }, 'small' + (place.hang === hang ? ' active' : ''));
    parts.push(
      h('div', { class: 'paneltitle' }, h('h2', {}, d.name), button('Fertig', () => { stagePick = null; render(); }, 'small')),
      block('Platz', 'Ziehe das Gerät im Bild oder stelle es hier genau ein.',
        field3('Von links', { min: 0, max: room.width, step: 0.1, format: meters }, () => place.x + room.width / 2,
          (v) => { place.x = round(v - room.width / 2, 2); }),
        field3('Von hinten', { min: 0, max: room.depth, step: 0.1, format: meters }, () => place.z + room.depth / 2,
          (v) => { place.z = round(v - room.depth / 2, 2); }),
        field3('Höhe', { min: 0, max: room.height, step: 0.1, format: meters }, () => place.y, (v) => { place.y = v; })),
      block('Ausrichtung', mover
        ? 'Richtung: wohin die Vorderseite zeigt, 0° zur Rückwand, 180° zum Publikum. Pan und Tilt in der Mitte zeigen stehend nach oben, hängend nach unten.'
        : 'Richtung: 0° zur Rückwand, 90° nach rechts, 180° zum Publikum. Neigung: 0° nach unten, 90° waagrecht, 180° nach oben.',
      field3('Richtung', { min: 0, max: 355, step: 5, format: degrees }, () => place.yaw, (v) => { place.yaw = v; }),
      mover ? h('div', { class: 'row' }, h('span', { class: 'hint' }, 'Montage:'), mount(false, 'Stehend'), mount(true, 'Hängend'))
        : d.kind === 'hazer' ? null
          : field3('Neigung', { min: 0, max: 180, step: 5, format: degrees }, () => place.tilt, (v) => { place.tilt = v; }),
      d.kind === 'hazer' ? null
        : field3('Lichtkegel', { min: 2, max: 60, step: 1, format: degrees }, () => place.beam, (v) => { place.beam = v; })));
  } else {
    parts.push(
      h('div', { class: 'paneltitle' }, h('h2', {}, 'Aufbauen')),
      hint('Tippe im Bild ein Gerät an, um es zu verschieben und auszurichten, oder wähle es hier:'),
      h('div', { class: 'chips' }, S.devices.map((x) => button(x.name, () => { stagePick = x.id; render(); }, 'chip'))));
  }
  parts.push(
    block('Raum', 'Größe des Raums in Metern.',
      field3('Breite', { min: 2, max: 40, step: 0.5, format: meters }, () => room.width, (v) => { room.width = v; fitRoom(); }),
      field3('Tiefe', { min: 2, max: 40, step: 0.5, format: meters }, () => room.depth, (v) => { room.depth = v; fitRoom(); }),
      field3('Höhe', { min: 2, max: 15, step: 0.1, format: meters }, () => room.height, (v) => { room.height = v; fitRoom(); })),
    h('div', { class: 'row' }, confirmButton('Alle Geräte neu anordnen', () => {
      stageEdit = fillPlaces({ room: { ...room }, places: {} });
      stageDirty = true;
      saveStage();
      render();
    })));
  return h('section', { class: 'sec panel' }, ...parts);
}

/* ------------------------------------------------------------ Abläufe */

function describe(p) {
  if (p.kind === 'chase') {
    const total = p.steps.reduce((sum, s) => sum + s.hold + s.fade, 0);
    return `${p.steps.length} ${p.steps.length === 1 ? 'Stimmung' : 'Stimmungen'} · eine Runde ${duration(total)}`;
  }
  if (p.kind === 'effect') return `${fxName(p)} · ${p.devices.length} Geräte · ${duration(p.period)}`;
  return `${SHAPES[p.shape]} · ${p.devices.length} Moving Heads · ${duration(p.period)}`;
}

function programCard(p) {
  const toggle = h('button', { type: 'button', class: 'play' });
  const card = h('div', { class: 'card program' }, toggle,
    h('div', { class: 'grow' }, h('div', { class: 'title' }, p.name), h('div', { class: 'hint' }, describe(p))),
    button('Ändern', () => programDialog(structuredCopy(p)), 'small'));
  let shown = null;
  const update = () => {
    const on = L.running.includes(p.id);
    if (on === shown) return;
    shown = on;
    toggle.replaceChildren(icon(on ? 'stop' : 'play', 22));
    toggle.classList.toggle('on', on);
    toggle.setAttribute('aria-label', on ? `${p.name} stoppen` : `${p.name} starten`);
    card.classList.toggle('running', on);
  };
  toggle.addEventListener('click', () => act(L.running.includes(p.id) ? 'program.stop' : 'program.start', { id: p.id }));
  update();
  updaters.push(update);
  return card;
}

function viewPrograms() {
  const chases = S.programs.filter((p) => p.kind === 'chase');
  const others = S.programs.filter((p) => p.kind !== 'chase');
  const newChase = () => programDialog({
    kind: 'chase', name: '', steps: S.scenes.slice(0, 3).map((s) => ({ scene: s.id, hold: 20, fade: 5 })),
  });
  return h('div', { class: 'page' },
    h('section', { class: 'sec' },
      h('h2', {}, 'Abläufe'),
      hint('Ein Ablauf zeigt deine Stimmungen nacheinander – in Schleife, bis du ihn stoppst.'),
      chases.map(programCard),
      chases.length ? null : hint('Noch kein Ablauf angelegt.'),
      h('div', { class: 'row' }, button('+ Neuer Ablauf', newChase, 'primary'))),
    h('details', { class: 'sec more', open: others.length ? '' : undefined },
      h('summary', {}, 'Für Fortgeschrittene: eigene Effekt- und Bewegungsprogramme'),
      hint('Meist reicht es, unter „Licht“ einen Effekt zu wählen und als Stimmung zu speichern. Hier legst du Programme mit eigener Geräteauswahl an.'),
      others.map(programCard),
      h('div', { class: 'row' },
        button('+ Effekt-Programm', () => programDialog({
          kind: 'effect', name: '', effect: 'colorfade', period: 20, spread: 0.5, brightness: 255, segments: true,
          devices: lights().filter((d) => d.kind !== 'movinghead').map((d) => d.id),
          colors: FX_DEFAULTS.colorfade.colors.slice(),
        })),
        heads().length ? button('+ Bewegung mit Wegpunkten', () => programDialog({
          kind: 'move', name: '', shape: 'points', period: 12, panSize: 90, tiltSize: 45, angle: 0, phase: 0,
          mirror: false, waypoints: [], devices: heads().map((d) => d.id),
        })) : null)));
}

function programDialog(p) {
  const body = h('div');
  const draw = () => {
    dialogUpdaters = [];
    const parts = [field('Name', textInput(p, 'name', { placeholder: p.kind === 'chase' ? 'z. B. Abendstimmung' : 'z. B. Party' }))];
    if (p.kind === 'chase') parts.push(...chaseForm(p, draw));
    if (p.kind === 'effect') parts.push(...effectForm(p, draw));
    if (p.kind === 'move') parts.push(...moveForm(p, draw));
    body.replaceChildren(...parts.filter(Boolean));
  };
  const save = async (start) => {
    const result = await act('program.save', { program: p });
    if (!result) return;
    p.id = result.id;
    if (start) await act('program.start', { id: result.id });
    closeDialog();
  };
  draw();
  const titles = { chase: 'Ablauf', effect: 'Effekt-Programm', move: 'Bewegungsprogramm' };
  openDialog(titles[p.kind], [body], [
    p.id ? confirmButton('Löschen', () => submit('program.delete', { id: p.id })) : null,
    button('Speichern', () => save(false)),
    button('Speichern & Start', () => save(true), 'primary'),
  ].filter(Boolean));
}

function chaseForm(p, draw) {
  if (!S.scenes.length) return [hint('Speichere zuerst unter „Licht“ ein paar Stimmungen.')];
  const swap = (i, j) => { [p.steps[i], p.steps[j]] = [p.steps[j], p.steps[i]]; draw(); };
  const total = p.steps.reduce((sum, s) => sum + Number(s.hold) + Number(s.fade), 0);
  return [
    h('h2', {}, 'Reihenfolge'),
    hint('Jede Stimmung wird eine Weile gezeigt, dann wird zur nächsten übergeblendet. Nach der letzten geht es von vorn los.'),
    ...p.steps.map((step, i) => h('div', { class: 'card step' },
      h('div', { class: 'row' },
        h('span', { class: 'num' }, i + 1),
        select(S.scenes.map((s) => [s.id, s.name]), step.scene, (v) => { step.scene = v; })),
      h('div', { class: 'row sentence' },
        h('label', {}, h('span', {}, 'zeigen'), h('span', {}, numberInput(step, 'hold', 0, 3600, 0.5), ' s')),
        h('label', {}, h('span', {}, 'überblenden'), h('span', {}, numberInput(step, 'fade', 0, 600, 0.5), ' s')),
        h('span', { class: 'moves' },
          h('button', { type: 'button', class: 'small', disabled: i === 0, 'aria-label': 'nach oben', onclick: () => swap(i, i - 1) }, '↑'),
          h('button', { type: 'button', class: 'small', disabled: i === p.steps.length - 1, 'aria-label': 'nach unten', onclick: () => swap(i, i + 1) }, '↓'),
          h('button', { type: 'button', class: 'small', 'aria-label': 'entfernen', onclick: () => { p.steps.splice(i, 1); draw(); } }, '✕'))))),
    h('div', { class: 'row' },
      button('+ Stimmung', () => { p.steps.push({ scene: S.scenes[0].id, hold: 20, fade: 5 }); draw(); }),
      button('Alle Stimmungen übernehmen', () => { p.steps = S.scenes.map((s) => ({ scene: s.id, hold: 20, fade: 5 })); draw(); }, 'small')),
    p.steps.length ? hint(`Eine Runde dauert ${duration(total)}.`) : null,
  ];
}

function effectForm(p, draw) {
  const custom = h('input', { type: 'color', value: '#00ff88', title: 'Eigene Farbe' });
  const add = (color) => { if (p.colors.length < 16) { p.colors.push(color); draw(); } };
  const css = (c) => {
    const preset = COLORS.find(([, , v]) => ['r', 'g', 'b', 'w', 'a', 'uv'].every((k) => (v[k] || 0) === (c[k] || 0)));
    return preset ? preset[1] : `rgb(${c.r || 0},${c.g || 0},${c.b || 0})`;
  };
  return [
    field('Art', select(Object.entries(EFFECTS), p.effect, (v) => { p.effect = v; draw(); })),
    formSlider('Dauer', p, 'period', { min: 0.5, max: 120, step: 0.5, format: duration }),
    formSlider('Helligkeit', p, 'brightness', { format: percent }),
    formSlider('Versatz', p, 'spread', { min: 0, max: 1, step: 0.05, format: (v) => Math.round(v * 100) + ' %' }),
    field('Richtung', select(DIRECTIONS, p.direction || 'forward', (v) => { p.direction = v; })),
    checkbox('Segmente einzeln ansteuern (LED-Bars, Moving Heads)', p.segments, (on) => { p.segments = on; }),
    ...(p.effect === 'rainbow' ? [] : [
      h('h2', {}, 'Farben (antippen entfernt)'),
      h('div', { class: 'swatches small' }, p.colors.map((c, i) => swatch(`Farbe ${i + 1} entfernen`, css(c), false,
        () => { p.colors.splice(i, 1); draw(); }))),
      h('div', { class: 'hint' }, 'Hinzufügen:'),
      h('div', { class: 'swatches small' }, COLORS.map(([name, color, value]) => swatch(name, color, false, () => add(value)))),
      h('div', { class: 'row' }, custom, button('+ eigene Farbe', () => add(hexColor(custom.value)), 'small')),
    ]),
    h('h2', {}, 'Geräte (Reihenfolge = Reihenfolge des Antippens)'),
    devicePicker(lights(), p.devices),
  ];
}

function moveForm(p, draw) {
  let target = 'all';
  const ids = () => (target === 'all' ? p.devices : [target]).filter((id) => device(id));
  const holder = h('div');
  const drawPad = () => {
    holder.replaceChildren(
      h('div', { class: 'row' }, 'Steuert:',
        [['all', 'alle'], ...p.devices.map((id) => [id, device(id).name])].map(([v, name]) =>
          button(name, () => { target = v; dialogUpdaters = []; drawPad(); }, 'small' + (v === target ? ' active' : '')))),
      p.devices.length ? positionControl(ids, dialogUpdaters) : hint('Kein Moving Head gewählt.'));
  };
  drawPad();
  const degrees = (v) => v + '°';
  const parts = [
    field('Muster', select(Object.entries(SHAPES), p.shape, (v) => { p.shape = v; draw(); })),
    formSlider('Umlauf', p, 'period', { min: 1, max: 120, step: 1, format: duration }),
    p.shape !== 'points' ? formSlider('Breite', p, 'panSize', { max: 360, format: degrees }) : null,
    p.shape !== 'points' ? formSlider('Höhe', p, 'tiltSize', { max: 180, format: degrees }) : null,
    p.shape === 'line' ? formSlider('Richtung', p, 'angle', { max: 180, format: (v) => `${v}° (0 = Pan, 90 = Tilt)` }) : null,
    formSlider('Versatz', p, 'phase', { max: 360, step: 5, format: degrees }),
    p.shape !== 'points' ? checkbox('Jeden zweiten Kopf spiegeln', p.mirror, (on) => { p.mirror = on; }) : null,
    h('h2', {}, 'Moving Heads'),
    devicePicker(heads(), p.devices, () => { target = 'all'; dialogUpdaters = []; drawPad(); }),
    h('h2', {}, p.shape === 'points' ? 'Position für den nächsten Wegpunkt' : 'Mittelposition'),
    holder,
  ];
  if (p.shape === 'points') {
    parts.push(
      button('+ Aktuelle Position als Wegpunkt', async () => {
        const result = await api('positions', { devices: p.devices });
        if (result) { p.waypoints.push(result.positions); draw(); }
      }, 'primary'),
      ...p.waypoints.map((point, i) => h('div', { class: 'row' },
        h('span', { class: 'grow hint' }, `${i + 1}. ` + Object.entries(point).map(([id, pos]) => {
          const d = device(id);
          return d ? `${d.name}: ${Math.round(pos.pan * d.panRange)}° / ${Math.round(pos.tilt * d.tiltRange)}°` : '';
        }).join(' · ')),
        button('anfahren', () => Object.entries(point).forEach(([id, pos]) =>
          api('position', { devices: [id], pan: pos.pan, tilt: pos.tilt })), 'small'),
        button('✕', () => { p.waypoints.splice(i, 1); draw(); }, 'small'))));
  }
  return parts;
}

/* ------------------------------------------------------------ Zeitplan */

function dayText(days) {
  const set = [...days].sort().join('');
  if (set === '0123456') return 'Täglich';
  if (set === '01234') return 'Montag bis Freitag';
  if (set === '56') return 'Am Wochenende';
  if (!days.length) return 'An keinem Tag';
  const sorted = [...days].sort();
  const parts = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j += 1;
    parts.push(j - i >= 2 ? `${DAYS[sorted[i]]}–${DAYS[sorted[j]]}` : sorted.slice(i, j + 1).map((d) => DAYS[d]).join(', '));
    i = j + 1;
  }
  return parts.join(', ');
}

function viewTimer() {
  const targetName = (s) => {
    if (s.action === 'off') return 'Alles aus';
    const item = (s.action === 'scene' ? S.scenes : S.programs).find((x) => x.id === s.target);
    return (s.action === 'scene' ? 'Stimmung „' : 'Ablauf „') + (item ? item.name : '?') + '“';
  };
  const sorted = [...S.schedules].sort((a, b) => a.time.localeCompare(b.time));
  return h('div', { class: 'page' }, h('section', { class: 'sec' },
    h('h2', {}, 'Zeitplan'),
    hint('Licht automatisch zu festen Uhrzeiten: zum Beispiel abends eine Stimmung, nachts alles aus.'),
    sorted.map((s) => h('div', { class: 'card timer' + (s.enabled ? '' : ' off') },
      switchToggle(s.enabled, (on) => act('schedule.save', { schedule: { ...s, enabled: on } }), `${s.time} Uhr an oder aus`),
      h('strong', { class: 'time' }, s.time),
      h('div', { class: 'grow' }, h('div', {}, targetName(s)), h('div', { class: 'hint' }, dayText(s.days))),
      button('Ändern', () => scheduleDialog(structuredCopy(s)), 'small'))),
    sorted.length ? null : hint('Noch keine Zeitpunkte.'),
    h('div', { class: 'row' }, button('+ Zeitpunkt', () => scheduleDialog(
      { time: '18:00', days: [0, 1, 2, 3, 4, 5, 6], action: 'scene', target: '', enabled: true }), 'primary')),
    hint(`Es gilt die Uhrzeit des Raspberry Pi (jetzt ${L.time} Uhr).`)));
}

function scheduleDialog(entry) {
  const body = h('div');
  const draw = () => {
    const items = entry.action === 'scene' ? S.scenes : S.programs;
    if (entry.action !== 'off' && !items.some((x) => x.id === entry.target)) entry.target = items[0] ? items[0].id : '';
    const preset = (label, days) => button(label, () => { entry.days = days; draw(); }, 'small' + (entry.days.join() === days.join() ? ' active' : ''));
    body.replaceChildren(...[
      field('Uhrzeit', h('input', { type: 'time', value: entry.time, oninput: (e) => { entry.time = e.target.value; } })),
      field('Tage', h('div', {},
        h('div', { class: 'row' }, preset('Täglich', [0, 1, 2, 3, 4, 5, 6]), preset('Mo–Fr', [0, 1, 2, 3, 4]), preset('Wochenende', [5, 6])),
        h('div', {}, DAYS.map((name, i) => checkbox(name, entry.days.includes(i), (on) => {
          entry.days = (on ? [...entry.days, i] : entry.days.filter((d) => d !== i)).sort();
          draw();
        }))))),
      field('Was passiert', select([['scene', 'Stimmung abrufen'], ['program', 'Ablauf starten'], ['off', 'Alles aus']],
        entry.action, (v) => { entry.action = v; draw(); })),
      entry.action !== 'off' ? field(entry.action === 'scene' ? 'Stimmung' : 'Ablauf',
        items.length ? select(items.map((x) => [x.id, x.name]), entry.target, (v) => { entry.target = v; })
          : hint(entry.action === 'scene' ? 'Noch keine Stimmung gespeichert.' : 'Noch kein Ablauf angelegt.')) : null,
    ].filter(Boolean));
  };
  draw();
  openDialog('Zeitpunkt', [body], [
    entry.id ? confirmButton('Löschen', () => submit('schedule.delete', { id: entry.id })) : null,
    button('Speichern', () => submit('schedule.save', { schedule: entry }), 'primary'),
  ].filter(Boolean));
}

/* ------------------------------------------------------------ Einrichten */

const profileById = (id) => S.profiles.find((p) => p.id === id);
const footprintOf = (d) => d.channels.length;

function nextAddress(size) {
  const end = Math.max(0, ...S.devices.map((d) => d.address + footprintOf(d) - 1));
  return end + size <= 512 ? end + 1 : 1;
}

function overlaps() {
  const list = [...S.devices].sort((a, b) => a.address - b.address);
  const out = [];
  list.forEach((a, i) => list.slice(i + 1).forEach((b) => {
    if (b.address < a.address + footprintOf(a)) out.push(`${a.name} und ${b.name}`);
  }));
  return out;
}

function deviceCard(d) {
  const profile = profileById(d.profile);
  return h('div', { class: 'card device' },
    h('div', { class: 'addr', title: 'DMX-Startadresse' }, h('small', {}, 'Adresse'), String(d.address).padStart(3, '0')),
    h('div', { class: 'grow' }, h('div', { class: 'title' }, d.name),
      h('div', { class: 'hint' }, `${profile ? profile.name : 'Profil fehlt'} · Modus „${d.mode}“`),
      h('div', { class: 'hint' }, `belegt Kanal ${d.address}–${d.address + footprintOf(d) - 1}`)),
    h('div', { class: 'buttons' },
      d.kind === 'hazer' ? null : button('Finden', () => act('identify', { id: d.id }), 'small'),
      button('Ändern', () => deviceDialog(d), 'small')));
}

function profileCard(p) {
  return h('div', { class: 'card row' },
    h('div', { class: 'grow' }, h('div', { class: 'title' }, `${p.manufacturer} ${p.name}`),
      h('div', { class: 'hint' }, `${KINDS[p.type]} · ${p.modes.map((m) => m.name).join(', ')}${p.builtin ? ' · fest hinterlegt' : ''}`)),
    button(p.builtin ? 'Kopieren' : 'Ändern', () => profileDialog(p), 'small'),
    h('a', { class: 'buttonlike small', href: '/api/profile?id=' + encodeURIComponent(p.id), download: p.id + '.json' }, 'Export'),
    p.builtin ? null : confirmButton('Löschen', () => act('profile.delete', { id: p.id })));
}

function viewSetup() {
  const conflicts = overlaps();
  const settings = S.settings;
  const save = (change) => act('settings.save', { settings: change });
  return h('div', { class: 'page' },
    S.warnings.map((w) => h('div', { class: 'card warning' }, w)),
    h('section', { class: 'sec' },
      h('h2', {}, 'Geräte'),
      hint('Stelle an jedem Gerät die angezeigte Adresse und den Modus ein. „Finden“ lässt das Gerät 5 Sekunden weiß blinken.'),
      conflicts.length ? h('div', { class: 'card warning' }, 'Adressbereiche überschneiden sich: ' + conflicts.join(', ')
        + '. Das ist nur richtig, wenn diese Geräte immer dasselbe tun sollen.') : null,
      [...S.devices].sort((a, b) => a.address - b.address).map(deviceCard),
      h('div', { class: 'row' }, button('+ Gerät hinzufügen', () => deviceDialog(null), 'primary'),
        button('Neues Rig …', rigDialog))),
    h('section', { class: 'sec' },
      h('h2', {}, 'Gruppen'),
      hint('Gruppen erscheinen unter „Licht“ als Kacheln. Ein Gerät darf in mehreren Gruppen sein.'),
      S.groups.map((g) => h('div', { class: 'card row' },
        h('div', { class: 'grow' }, h('div', { class: 'title' }, g.name),
          h('div', { class: 'hint' }, g.devices.map((id) => (device(id) || {}).name).filter(Boolean).join(', ') || 'keine Geräte')),
        button('Ändern', () => groupDialog(g), 'small'))),
      h('div', { class: 'row' }, button('+ Gruppe', () => groupDialog(null)))),
    h('section', { class: 'sec' },
      h('h2', {}, 'Anschluss'),
      field('USB-DMX', select([['auto', 'Automatisch erkennen'], ['opendmx', 'Open DMX (FTDI-Kabel)'],
        ['pro', 'DMX USB Pro kompatibel'], ['udmx', 'uDMX'], ['sim', 'Simulation (ohne Hardware)']],
      settings.driver, (v) => save({ driver: v }))),
      h('details', { class: 'more' }, h('summary', {}, 'Erweitert'),
        field('Gerätedatei', h('input', {
          type: 'text', value: settings.devicePath, placeholder: 'leer = automatisch, sonst z. B. /dev/ttyUSB0',
          onchange: (e) => save({ devicePath: e.target.value }),
        })))),
    h('section', { class: 'sec' },
      h('h2', {}, 'Sicherheit und Neustart'),
      field('Nebel aus nach', h('div', { class: 'row inline' }, h('input', {
        type: 'number', min: 0, max: 1440, value: settings.hazerAutoOff, inputmode: 'numeric',
        onchange: (e) => save({ hazerAutoOff: Number(e.target.value) }),
      }), 'Minuten (0 = nie)')),
      checkbox('Nach Neustart oder Stromausfall das letzte Licht wiederherstellen', settings.restore,
        (on) => save({ restore: on }))),
    h('details', { class: 'sec more' },
      h('summary', {}, 'Geräteprofile – für neue Gerätetypen'),
      hint('Ein Profil beschreibt, welche DMX-Kanäle ein Gerätetyp hat. Für PAR, BARbara, Moving Head und Hazer sind sie schon hinterlegt.'),
      h('div', { class: 'row' },
        button('+ Neues Profil', () => profileDialog(null)),
        h('label', { class: 'buttonlike' }, 'Datei importieren',
          h('input', { type: 'file', accept: '.qxf,.json,.xml', hidden: true, onchange: importFile }))),
      hint('Importieren: QLC+-Gerätedateien (.qxf), Open Fixture Library (JSON) oder eigene JSON-Dateien.'),
      S.profiles.map(profileCard)));
}

async function importFile(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) { toast('Datei ist zu groß (höchstens 2 MB)', true); return; }
  const result = await act('profile.import', { filename: file.name, content: await file.text() });
  if (result) toast(`„${result.name}“ importiert (${result.modes} ${result.modes === 1 ? 'Modus' : 'Modi'})`);
  event.target.value = '';
}

function defaultGroup(kind) {
  if (kind === 'hazer') return '';
  const g = S.groups.find((x) => x.devices.some((id) => (device(id) || {}).kind === kind));
  return g ? g.id : 'new';
}

const channelCount = (n) => `${n} ${n === 1 ? 'Kanal' : 'Kanäle'}`;

/** Adressen wie auf dem Server: der Reihe nach, mit tidy auf glatten Zehnern (1, 11, 21 …). */
function rigPlan(rows, tidy) {
  const plan = [];
  let address = 1;
  for (const row of rows) {
    const profile = profileById(row.profile);
    const mode = profile && (profile.modes.find((m) => m.name === row.mode) || profile.modes[0]);
    const count = Math.max(0, Math.min(128, Math.round(Number(row.count) || 0)));
    if (!mode || !count) continue;
    const size = mode.channels.length;
    let first = 0;
    let last = 0;
    for (let i = 0; i < count; i++) {
      if (tidy && address > 1) address = Math.floor((address - 2) / 10 + 1) * 10 + 1;
      if (!i) first = address;
      last = address;
      address += size;
    }
    plan.push({ profile, mode, count, first, last, end: address - 1 });
  }
  return plan;
}

/** Neues Rig: Geräte und Anzahl wählen, Adressen werden vergeben, der Rest fängt neu an. */
function rigDialog() {
  const order = ['par', 'bar', 'movinghead', 'hazer', 'other'];
  const rank = (p) => (order.includes(p.type) ? order.indexOf(p.type) : order.length);
  const rows = [...S.profiles].sort((a, b) => rank(a) - rank(b)).map((p) => {
    const used = S.devices.filter((d) => d.profile === p.id);
    return { profile: p.id, mode: used.length ? used[0].mode : p.modes[0].name, count: used.length };
  });
  const draft = { tidy: true };
  const body = h('div');
  const summary = h('div');
  const updateSummary = () => {
    const plan = rigPlan(rows, draft.tidy);
    const end = plan.length ? plan[plan.length - 1].end : 0;
    const total = plan.reduce((sum, x) => sum + x.count, 0);
    summary.replaceChildren(
      plan.length ? h('div', { class: 'card' }, plan.map((x) => h('div', { class: 'hint' },
        `${x.count} × ${x.profile.name} (${channelCount(x.mode.channels.length)}): Adresse ${x.first}`
        + (x.count > 1 ? ` bis ${x.last}` : '')))) : hint('Noch keine Geräte gewählt.'),
      end > 512 ? h('div', { class: 'card warning' }, `Das sind ${end} Kanäle, ein DMX-Anschluss hat nur 512. Weniger Geräte wählen, einen kleineren Modus nehmen oder glatte Adressen ausschalten.`)
        : total ? hint(`${total} ${total === 1 ? 'Gerät' : 'Geräte'}, belegt Kanal 1 bis ${end}.`) : null);
  };
  const draw = () => {
    body.replaceChildren(
      hint('Wähle, welche Geräte du benutzt und wie viele davon. Die Adressen werden der Reihe nach vergeben, Gruppen und Beispiel-Stimmungen entstehen von selbst.'),
      ...rows.map((row) => {
        const profile = profileById(row.profile);
        const count = numberInput(row, 'count', 0, 128);
        count.addEventListener('input', updateSummary);
        return h('div', { class: 'card rigrow' + (Number(row.count) > 0 ? ' on' : '') },
          h('div', { class: 'grow' },
            h('div', { class: 'title' }, `${profile.manufacturer} ${profile.name}`),
            h('div', { class: 'hint' }, KINDS[profile.type] || 'Gerät'),
            profile.modes.length > 1
              ? select(profile.modes.map((m) => [m.name, `${m.name} (${channelCount(m.channels.length)})`]), row.mode,
                (v) => { row.mode = v; updateSummary(); })
              : h('div', { class: 'hint' }, channelCount(profile.modes[0].channels.length))),
          h('label', { class: 'count' }, h('span', {}, 'Anzahl'), count));
      }),
      checkbox('Glatte Adressen (1, 11, 21 …), leichter am Gerät einzustellen', draft.tidy,
        (on) => { draft.tidy = on; updateSummary(); }),
      summary,
      h('div', { class: 'card warning' }, 'Ein neues Rig ersetzt Geräte, Gruppen, Stimmungen, Abläufe, Zeitplan und Raum. '
        + 'Anschluss-Einstellungen und eigene Farbeffekte bleiben. Die bisherige Konfiguration wird vorher gesichert.'),
      hint('Ein Gerät, das hier fehlt, legst du zuerst unter „Geräteprofile“ an oder importierst es.'));
    updateSummary();
  };
  draw();
  openDialog('Neues Rig', [body], [
    confirmButton('Neues Rig starten', async () => {
      const devices = rows.filter((r) => Number(r.count) > 0)
        .map((r) => ({ profile: r.profile, mode: r.mode, count: Number(r.count) }));
      const result = await act('rig.new', { devices, tidy: draft.tidy });
      if (!result) return;
      closeDialog();
      toast(`Neues Rig mit ${result.devices} Geräten. Die alte Konfiguration liegt als ${result.backup} im Ordner data.`);
    }),
  ]);
}

function deviceDialog(d) {
  const first = S.profiles[0];
  const draft = d ? {
    id: d.id, name: d.name, profile: d.profile, mode: d.mode, address: d.address,
    invertPan: d.invertPan, invertTilt: d.invertTilt,
  } : { name: '', profile: first.id, mode: first.modes[0].name, address: 0, invertPan: false, invertTilt: false, group: '' };
  const extra = { count: 1, groupChosen: false };
  const body = h('div');
  const draw = () => {
    const profile = profileById(draft.profile) || first;
    const mode = profile.modes.find((m) => m.name === draft.mode) || profile.modes[0];
    draft.mode = mode.name;
    if (!d) {
      draft.address = nextAddress(mode.channels.length);
      if (!draft.name || draft.auto === draft.name) draft.name = draft.auto = profile.name;
      if (!extra.groupChosen) draft.group = defaultGroup(profile.type);
    }
    body.replaceChildren(...[
      field('Gerätetyp', select(S.profiles.map((p) => [p.id, `${p.manufacturer} ${p.name}`]), draft.profile,
        (v) => { draft.profile = v; draw(); })),
      field('DMX-Modus', select(profile.modes.map((m) => [m.name, `${m.name} (${m.channels.length} Kanäle)`]), draft.mode,
        (v) => { draft.mode = v; draw(); })),
      field('Name', textInput(draft, 'name')),
      d ? null : field('Anzahl', numberInput(extra, 'count', 1, 64)),
      field('Startadresse', numberInput(draft, 'address', 1, 512)),
      d ? null : field('Gruppe', select([['', 'keine'], ...S.groups.map((g) => [g.id, g.name]), ['new', 'neue Gruppe anlegen']],
        draft.group, (v) => { draft.group = v; extra.groupChosen = true; })),
      profile.type === 'movinghead' ? checkbox('Pan umkehren', draft.invertPan, (on) => { draft.invertPan = on; }) : null,
      profile.type === 'movinghead' ? checkbox('Tilt umkehren', draft.invertTilt, (on) => { draft.invertTilt = on; }) : null,
      hint('Stelle am Gerät denselben Modus und dieselbe Startadresse ein. Bei mehreren Geräten zählt die Adresse automatisch weiter.'),
    ].filter(Boolean));
  };
  draw();
  openDialog(d ? 'Gerät ändern' : 'Gerät hinzufügen', [body], [
    d ? confirmButton('Löschen', () => submit('device.delete', { id: d.id })) : null,
    button('Speichern', () => submit('device.save', { device: draft, count: extra.count, group: draft.group }), 'primary'),
  ].filter(Boolean));
}

function groupDialog(g) {
  const draft = g ? { id: g.id, name: g.name, devices: [...g.devices] } : { name: '', devices: [] };
  openDialog(g ? 'Gruppe ändern' : 'Neue Gruppe', [
    field('Name', textInput(draft, 'name', { placeholder: 'z. B. Bühne links' })),
    h('h2', {}, 'Geräte'),
    devicePicker(lights(), draft.devices),
  ], [
    g ? confirmButton('Löschen', () => submit('group.delete', { id: g.id })) : null,
    button('Speichern', () => submit('group.save', { group: draft }), 'primary'),
  ].filter(Boolean));
}

function profileDialog(source) {
  const editing = source && !source.builtin;
  const p = source ? structuredCopy(source)
    : { manufacturer: '', name: '', type: 'par', modes: [{ name: 'Standard', channels: [{ name: 'Dimmer', type: 'dimmer' }] }] };
  if (source && source.builtin) p.name += ' (Kopie)';
  if (!editing) delete p.id;
  delete p.builtin;
  let current = 0;
  const body = h('div');
  const draw = () => {
    const mode = p.modes[current];
    const channels = mode.channels;
    const swap = (i, j) => { if (j >= 0 && j < channels.length) { [channels[i], channels[j]] = [channels[j], channels[i]]; draw(); } };
    body.replaceChildren(...[
      field('Hersteller', textInput(p, 'manufacturer')),
      field('Name', textInput(p, 'name')),
      field('Gerätetyp', select(S.deviceTypes.map((t) => [t, KINDS[t]]), p.type, (v) => { p.type = v; draw(); })),
      p.type === 'movinghead' ? field('Pan-Bereich (°)', numberInput(Object.assign(p, { panRange: p.panRange || 540 }), 'panRange', 1, 1440)) : null,
      p.type === 'movinghead' ? field('Tilt-Bereich (°)', numberInput(Object.assign(p, { tiltRange: p.tiltRange || 270 }), 'tiltRange', 1, 1440)) : null,
      h('h2', {}, 'DMX-Modi'),
      h('div', { class: 'row' },
        p.modes.map((m, i) => button(m.name || `Modus ${i + 1}`, () => { current = i; draw(); }, 'small' + (i === current ? ' active' : ''))),
        button('+ Modus', () => {
          p.modes.push({ name: `Modus ${p.modes.length + 1}`, channels: structuredCopy(channels) });
          current = p.modes.length - 1;
          draw();
        }, 'small')),
      field('Modusname', textInput(mode, 'name')),
      hint('Je Kanal: Name, Art, Segment (bei Geräten mit mehreren Farbzonen ab 0), Grundwert.'),
      ...channels.map((c, i) => h('div', { class: 'channel' },
        h('span', { class: 'hint' }, i + 1),
        textInput(c, 'name', { placeholder: 'Name' }),
        select(S.channelTypes.map((t) => [t, TYPES[t]]), c.type, (v) => { c.type = v; }),
        h('label', { class: 'mini' }, 'Segment',
          h('input', { type: 'number', min: 0, max: 255, value: c.head || 0, oninput: (e) => { c.head = Number(e.target.value); } })),
        h('label', { class: 'mini' }, 'Grundwert',
          h('input', { type: 'number', min: 0, max: 255, value: c.default || 0, oninput: (e) => { c.default = Number(e.target.value); } })),
        h('span', {},
          button('↑', () => swap(i, i - 1), 'small'),
          button('↓', () => swap(i, i + 1), 'small'),
          button('✕', () => { if (channels.length > 1) { channels.splice(i, 1); draw(); } }, 'small')))),
      h('div', { class: 'row' },
        button('+ Kanal', () => { channels.push({ name: '', type: 'other' }); draw(); }),
        p.modes.length > 1 ? confirmButton('Modus löschen', () => { p.modes.splice(current, 1); current = 0; draw(); }) : null),
    ].filter(Boolean));
  };
  draw();
  openDialog(editing ? 'Profil ändern' : 'Neues Profil', [body], [
    button('Speichern', () => submit('profile.save', { profile: p, replaceId: editing ? source.id : null }), 'primary'),
  ]);
}

/* ------------------------------------------------------------ Start */

const VIEWS = { live: viewLive, stage: viewStage, programs: viewPrograms, timer: viewTimer, setup: viewSetup };

function render() {
  updaters = [];
  document.documentElement.style.setProperty('--header', $('header').offsetHeight + 'px');
  for (const off of [...flashOffs]) off();
  $('#tabs').replaceChildren(...PAGES.map(([id, label, name]) => h('button', {
    type: 'button', class: id === page ? 'active' : '', 'aria-current': id === page ? 'page' : undefined,
    onclick: () => { page = id; render(); window.scrollTo(0, 0); },
  }, icon(name, 22), h('span', {}, label))));
  $('#main').replaceChildren(VIEWS[page]());
}

$('#master').addEventListener('input', (e) => {
  e.target.dataset.touched = Date.now();
  e.target.style.setProperty('--p', (e.target.value / 255) * 100 + '%');
  $('#masterout').textContent = percent(e.target.value);
  send('master', 'master', { value: Number(e.target.value) });
});
$('#blackout').addEventListener('click', () => act('blackout', { on: !L.blackout }));
$('#alloff').addEventListener('click', () => act('alloff'));
$('#help').addEventListener('click', () => { showHelp = true; page = 'live'; render(); window.scrollTo(0, 0); });
$('#dialog').addEventListener('close', () => { dialogUpdaters = []; });
document.addEventListener('visibilitychange', () => { if (document.hidden) for (const off of [...flashOffs]) off(); });

(async function loop() {
  for (;;) {
    try {
      await refresh();
    } catch (error) {
      const status = $('#status');
      status.textContent = 'Keine Verbindung zum Controller';
      status.classList.remove('ok');
      console.error(error);
    }
    await sleep(page === 'stage' ? 100 : 400); // die 3D-Ansicht braucht flüssigere Werte
  }
}());
