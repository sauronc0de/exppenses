'use strict';

/* ================================================================
   Utilities
   ================================================================ */
const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';
const state = {
  me: null, taxonomy: null, rows: [], latest: [], analytics: null, previous: null, previousRange: null,
  page: 1, count: 0, limit: 25, sort: 'date:desc', comparison: [], granularity: null, series: 'expense', catKind: 'expense', catGroup: null,
  filters: new URLSearchParams(), revision: 0, editing: null, pending: false, loading: false,
  view: 'overview', settingsKind: 'categories',
};
const PALETTE = 10;

const node = (tag, className, text) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};
const svgNode = (tag, attrs = {}, text) => {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) e.setAttribute(key, String(value));
  if (text !== undefined) e.textContent = text;
  return e;
};
const icon = (paths) => {
  const svg = svgNode('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  for (const d of paths) svg.append(svgNode('path', { d }));
  return svg;
};
// System categories (transfers) never appear in pickers, filters or settings.
const visibleTaxonomy = (t) => ({ ...t, categories: t.categories.filter((c) => !c.system) });
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* storage unavailable */ } },
};

/* ---------- Money ---------- */
let moneyFormat, compactFormat;
function setupFormats() {
  const currency = state.me?.currency || 'EUR';
  moneyFormat = new Intl.NumberFormat('ca-ES', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
  compactFormat = new Intl.NumberFormat('ca-ES', { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 });
}
setupFormats();
const money = (cents) => moneyFormat.format(cents / 100);
const moneyShort = (cents) => (Math.abs(cents) >= 100000 ? compactFormat.format(cents / 100) : new Intl.NumberFormat('ca-ES', { style: 'currency', currency: state.me?.currency || 'EUR', maximumFractionDigits: 0 }).format(cents / 100));
const currencySymbol = () => moneyFormat.formatToParts(1).find((p) => p.type === 'currency')?.value || state.me?.currency || '€';
const number = (n) => new Intl.NumberFormat('ca-ES').format(n);

/* ---------- Dates (civil dates, local, ISO strings) ---------- */
const pad = (n) => String(n).padStart(2, '0');
const toISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const today = () => toISO(new Date());
const addDays = (s, n) => { const d = parseISO(s); d.setDate(d.getDate() + n); return toISO(d); };
const monthStart = (s) => `${s.slice(0, 7)}-01`;
const monthEnd = (s) => { const d = parseISO(s); return toISO(new Date(d.getFullYear(), d.getMonth() + 1, 0)); };
const addMonths = (s, n) => { const d = parseISO(monthStart(s)); return toISO(new Date(d.getFullYear(), d.getMonth() + n, 1)); };
const dayDiff = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 86400000);
const validISO = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && s >= '1900-01-01' && s <= '2100-12-31' && toISO(parseISO(s)) === s;
function monthsSpan(from, to) {
  if (from !== monthStart(from) || to !== monthEnd(to)) return 0;
  const a = parseISO(from), b = parseISO(to);
  return (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth() + 1;
}
const capitalize = (s) => s.charAt(0).toLocaleUpperCase('ca') + s.slice(1);
const cleanDate = (s) => s.replace(/^de /, '').replace(/ del? (\d{4})/, ' $1');
const fmt = (options) => { const f = new Intl.DateTimeFormat('ca-ES', options); return { format: (d) => cleanDate(f.format(d)) }; };
const F = {
  monthYear: fmt({ month: 'long', year: 'numeric' }),
  monthShort: fmt({ month: 'short' }),
  monthShortYear: fmt({ month: 'short', year: 'numeric' }),
  dayMonth: fmt({ day: 'numeric', month: 'short' }),
  dayMonthYear: fmt({ day: 'numeric', month: 'short', year: 'numeric' }),
  weekdayLong: fmt({ weekday: 'long', day: 'numeric', month: 'long' }),
  weekdayLongYear: fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
  full: fmt({ day: 'numeric', month: 'long', year: 'numeric' }),
};
const cleanMonth = cleanDate;
function periodLabel(from, to) {
  const span = monthsSpan(from, to);
  const a = parseISO(from), b = parseISO(to);
  const sameYear = a.getFullYear() === b.getFullYear();
  if (from === to) return capitalize(F.weekdayLongYear.format(a));
  if (span === 1) return capitalize(cleanMonth(F.monthYear.format(a)));
  if (span === 12 && a.getMonth() === 0) return `Any ${a.getFullYear()}`;
  if (span % 12 === 0 && a.getMonth() === 0) return `${a.getFullYear()} – ${b.getFullYear()}`;
  if (span) return sameYear
    ? `${capitalize(cleanMonth(F.monthShort.format(a)))} – ${cleanMonth(F.monthShortYear.format(b))}`
    : `${capitalize(cleanMonth(F.monthShortYear.format(a)))} – ${cleanMonth(F.monthShortYear.format(b))}`;
  return sameYear ? `${F.dayMonth.format(a)} – ${F.dayMonthYear.format(b)}` : `${F.dayMonthYear.format(a)} – ${F.dayMonthYear.format(b)}`;
}
function shortPeriodLabel(from, to) {
  const span = monthsSpan(from, to);
  if (span === 1) return cleanMonth(F.monthYear.format(parseISO(from)));
  if (span === 12 && from.endsWith('-01-01')) return from.slice(0, 4);
  return periodLabel(from, to).toLocaleLowerCase('ca');
}
function shiftRange(from, to, direction) {
  const span = monthsSpan(from, to);
  if (span) { const start = addMonths(from, direction * span); return [start, monthEnd(addMonths(start, span - 1))]; }
  const length = dayDiff(from, to) + 1;
  return [addDays(from, direction * length), addDays(to, direction * length)];
}
const presets = {
  'this-month': () => [monthStart(today()), monthEnd(today())],
  'last-month': () => { const s = addMonths(today(), -1); return [s, monthEnd(s)]; },
  'last-3': () => [addMonths(today(), -2), monthEnd(today())],
  'last-6': () => [addMonths(today(), -5), monthEnd(today())],
  'last-12': () => [addMonths(today(), -11), monthEnd(today())],
  'this-year': () => [`${today().slice(0, 4)}-01-01`, `${today().slice(0, 4)}-12-31`],
  'last-year': () => { const y = Number(today().slice(0, 4)) - 1; return [`${y}-01-01`, `${y}-12-31`]; },
  'last-3y': () => [`${Number(today().slice(0, 4)) - 2}-01-01`, `${today().slice(0, 4)}-12-31`],
  'last-5y': () => [`${Number(today().slice(0, 4)) - 4}-01-01`, `${today().slice(0, 4)}-12-31`],
  'last-10y': () => [`${Number(today().slice(0, 4)) - 9}-01-01`, `${today().slice(0, 4)}-12-31`],
};
function matchPreset(from, to) {
  for (const [key, make] of Object.entries(presets)) { const [a, b] = make(); if (a === from && b === to) return key; }
  return '';
}

/* ---------- Categories: stable colours and friendly icons ---------- */
const ICONS = [
  ['bars', '☕'], ['cafe', '☕'], ['persones', '🧑'], ['cura personal', '🧴'], ['manteniment', '🪛'], ['mobles', '🛋️'], ['ametller', '🍫'],
  ['allotj', '🏨'], ['hotel', '🏨'], ['assegur', '🛡️'], ['amatller', '🍫'], ['esclat', '🛒'], ['mercadona', '🛒'], ['fussimanya', '🥩'], ['forn', '🥖'], ['mercat', '🧺'],
  ['tecnolog', '💻'], ['videojoc', '🎮'], ['cultura', '🎭'], ['aniversari', '🎂'], ['nadal', '🎄'], ['reis', '🎄'], ['taller', '🔧'], ['itv', '📋'], ['gasolin', '⛽'], ['combustib', '⛽'], ['gasoil', '⛽'], ['multa', '🚨'], ['peatge', '🛣️'], ['aparca', '🅿️'], ['circulac', '🧾'], ['subscrip', '📺'],
  ['nomina', '💼'], ['sou', '💼'], ['salari', '💼'], ['devoluc', '↩️'], ['ajut', '🤝'], ['ingress', '💰'], ['interes', '📈'], ['cobra', '💰'],
  ['gas', '🔥'], ['llum', '💡'], ['electric', '💡'], ['aigua', '💧'], ['oci', '🎬'], ['aliment', '🛒'], ['super', '🛒'], ['compra', '🛒'],
  ['transport', '🚗'], ['cotxe', '🚗'], ['benzina', '⛽'], ['llar', '🏠'], ['casa', '🏠'], ['lloguer', '🔑'], ['hipoteca', '🔑'], ['salut', '💊'],
  ['farmac', '💊'], ['metge', '🩺'], ['restaur', '🍽️'], ['menjar', '🍽️'], ['roba', '👕'], ['educa', '📚'], ['escola', '📚'], ['nens', '🧸'],
  ['mascot', '🐾'], ['viatge', '✈️'], ['vacanc', '🏖️'], ['telef', '📱'], ['mobil', '📱'], ['internet', '🌐'], ['assegur', '🛡️'], ['impost', '🧾'],
  ['regal', '🎁'], ['futbol', '⚽'], ['gym', '🏋️'], ['esport', '🏅'], ['gimn', '🏋️'], ['subscrip', '📺'], ['bellesa', '💄'], ['bancs', '🏦'], ['banc', '🏦'], ['altres', '📦'],
];
const fold = (s) => s.toLocaleLowerCase('ca').normalize('NFD').replace(/[̀-ͯ]/g, '');
function categoryIcon(name) {
  const key = fold(name || '');
  for (const [needle, emoji] of ICONS) if (key.includes(needle)) return emoji;
  return [...(name || '?').trim()][0]?.toLocaleUpperCase('ca') || '?';
}
function categoryColor(id) {
  const list = state.taxonomy ? [...state.taxonomy.categories].sort((a, b) => a.id - b.id) : [];
  const index = list.findIndex((c) => c.id === Number(id));
  return `var(--c${((index < 0 ? Number(id) : index) % PALETTE) + 1})`;
}
const groupOf = (categoryId) => {
  const c = state.taxonomy?.categories.find((x) => x.id === Number(categoryId));
  return c?.group_id ? state.taxonomy.groups.find((g) => g.id === c.group_id) || null : null;
};
function groupColor(groupId) {
  const first = state.taxonomy.categories.filter((c) => c.group_id === groupId).sort((a, b) => a.id - b.id)[0];
  return first ? categoryColor(first.id) : `var(--c${(groupId % PALETTE) + 1})`;
}
// Groups named like "Cotxe" / "Vehicles" / "Moto" hold car expenses: their movements can carry a vehicle.
const carGroupIds = () => new Set((state.taxonomy?.groups || []).filter((g) => /cotxe|vehicle|moto/.test(fold(g.name))).map((g) => g.id));
const isCarCategory = (categoryId) => { const g = groupOf(categoryId); return !!g && carGroupIds().has(g.id); };
const vehicleColor = (id) => { const list = [...(state.taxonomy?.vehicles || [])].sort((a, b) => a.id - b.id); const i = list.findIndex((v) => v.id === id); return `var(--c${((i < 0 ? id : i) * 3 % PALETTE) + 1})`; };
const fullName = (categoryId, name) => { const g = groupOf(categoryId); return g ? `${g.name} › ${name}` : name; };
function iconBox(color, name) {
  const box = node('span', 'cat-icon', categoryIcon(name));
  box.style.setProperty('--cat', color); box.setAttribute('aria-hidden', 'true'); return box;
}
function catIcon(id, name, tag = 'span') {
  const box = node(tag, 'cat-icon', categoryIcon(name));
  box.style.setProperty('--cat', categoryColor(id));
  box.setAttribute('aria-hidden', 'true');
  return box;
}

/* ================================================================
   API
   ================================================================ */
async function api(path, method = 'GET', payload) {
  const options = { method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
  if (payload !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.headers['X-Exppenses-Request'] = '1';
    options.body = JSON.stringify(payload);
  }
  let response;
  try { response = await fetch(path, options); }
  catch { throw new Error('No s’ha pogut connectar. Comproveu la connexió a Tailscale i torneu-ho a provar.'); }
  let data;
  try { data = await response.json(); }
  catch { throw new Error(`Resposta inesperada del servidor (${response.status}).`); }
  if (!response.ok) {
    const error = new Error(response.status === 409 ? `${data.error || 'Conflicte'} · Algú ho ha canviat mentrestant: tanqueu, actualitzeu i torneu-ho a provar.` : (data.error || `Error ${response.status}`));
    error.status = response.status;
    throw error;
  }
  return data;
}

/* ================================================================
   Feedback
   ================================================================ */
function notice(message, retry = false) {
  const box = $('notice'); box.replaceChildren(); box.hidden = !message;
  if (!message) return;
  box.append(node('span', '', message));
  if (retry) {
    const button = node('button', 'button small', 'Torna-ho a provar'); button.type = 'button';
    button.addEventListener('click', () => (state.me ? reloadAll() : init()));
    box.append(button);
  }
}
let toastTimer;
function toast(message) {
  const box = $('toast'); box.textContent = message; box.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { box.hidden = true; }, 2600);
}
function formError(id, message) { $(id).textContent = message; $(id).hidden = !message; }

/* ================================================================
   Filters & period
   ================================================================ */
function captureFilters() {
  state.filters = new URLSearchParams();
  for (const [key, value] of new FormData($('filters'))) if (value) state.filters.set(key, String(value).trim());
  if (!state.filters.get('q')) state.filters.delete('q');
}
function query({ page = state.page, limit = state.limit, sort = state.sort, compare = true, range = null } = {}) {
  const params = new URLSearchParams(state.filters);
  if (range) { params.set('from', range[0]); params.set('to', range[1]); }
  params.set('page', page); params.set('limit', limit);
  const [field, direction] = sort.split(':');
  params.set('sort', field); params.set('direction', direction);
  if (compare && state.comparison.length) params.set('compare', state.comparison.join(','));
  return params.toString();
}
function setDates(from, to) { $('filter-from').value = from; $('filter-to').value = to; }
function apply({ keepGranularity = false } = {}) {
  const from = $('filter-from').value, to = $('filter-to').value;
  if (!validISO(from) || !validISO(to)) { notice('Introduïu dues dates vàlides entre 1900 i 2100.'); return; }
  if (from > to) { notice('La data inicial ha de ser anterior o igual a la final.'); return; }
  if (dayDiff(from, to) + 1 > 3660) { notice('El període màxim és de 3.660 dies.'); return; }
  if (!keepGranularity) state.granularity = null;
  captureFilters(); state.page = 1;
  syncFilterUI();
  refresh();
}
function setPeriod(from, to) { setDates(from, to); apply(); }
function syncFilterUI() {
  const from = state.filters.get('from'), to = state.filters.get('to');
  $('period-label').textContent = periodLabel(from, to);
  $('period-preset').value = matchPreset(from, to);
  $('period-kicker').textContent = from <= today() && today() <= to ? 'Període actual' : 'Període';
  $('period-prev').disabled = shiftRange(from, to, -1)[0] < '1900-01-01';
  $('period-next').disabled = shiftRange(from, to, 1)[1] > '2100-12-31';
  renderActiveFilters();
}
const filterDefs = [
  ['group', 'groups', 'filter-group'],
  ['category', 'categories', 'filter-category'],
  ['account', 'accounts', 'filter-account'],
  ['tag', 'tags', 'filter-tag'],
  ['not_tag', 'tags', 'filter-not-tag'],
  ['vehicle', 'vehicles', 'filter-vehicle'],
];
function renderActiveFilters() {
  const box = $('active-filters'); box.replaceChildren();
  const chips = [];
  const q = state.filters.get('q');
  if (q) chips.push([`«${q}»`, () => { $('search').value = ''; }]);
  for (const [key, kind, id] of filterDefs) {
    const value = state.filters.get(key);
    if (!value || !state.taxonomy) continue;
    const item = state.taxonomy[kind].find((x) => String(x.id) === value);
    if (item) chips.push([key === 'not_tag' ? `Sense #${item.name}` : kind === 'groups' ? `Grup: ${item.name}` : kind === 'vehicles' ? `🚗 ${item.name}` : kind === 'categories' ? fullName(item.id, item.name) : item.name, () => { $(id).value = ''; }, kind === 'categories' ? item : null]);
  }
  const kind = state.filters.get('kind');
  if (kind) chips.push([kind === 'income' ? 'Només ingressos' : kind === 'transfer' ? 'Només transferències' : 'Només despeses', () => { $('filter-kind').value = ''; }]);
  for (const [label, clear, category] of chips) {
    const chip = node('button', `chip removable${label.startsWith('Sense #') ? ' negative' : ''}`); chip.type = 'button';
    chip.setAttribute('aria-label', `Treu el filtre ${label}`);
    if (category) { const dot = node('span', 'dot'); chip.style.setProperty('--cat', categoryColor(category.id)); chip.append(dot); }
    chip.append(node('span', '', label));
    const x = node('span', 'x'); x.append(icon(['M6 6l12 12M18 6L6 18'])); chip.append(x);
    chip.addEventListener('click', () => { clear(); apply({ keepGranularity: true }); });
    box.append(chip);
  }
  if (chips.length > 1) {
    const all = node('button', 'text-button', 'Treu-los tots'); all.type = 'button';
    all.addEventListener('click', () => { $('search').value = ''; for (const [, , id] of filterDefs) $(id).value = ''; $('filter-kind').value = ''; apply({ keepGranularity: true }); });
    box.append(all);
  }
  box.hidden = !chips.length;
  const count = chips.length;
  $('filters-count').textContent = count; $('filters-count').hidden = !count;
}
function toggleCategoryFilter(id) {
  const select = $('filter-category');
  select.value = select.value === String(id) ? '' : String(id);
  apply({ keepGranularity: true });
}
function options(select, items, placeholder, current = '', keepArchived = false) {
  select.replaceChildren();
  if (placeholder !== null) { const option = node('option', '', placeholder); option.value = ''; select.append(option); }
  for (const item of items) {
    if (item.archived && !keepArchived && String(item.id) !== String(current)) continue;
    const option = node('option', '', item.name + (item.archived ? ' · arxivat' : ''));
    option.value = item.id; select.append(option);
  }
  select.value = String(current);
}
function renderTaxonomyFilters() {
  for (const [key, kind, id] of filterDefs) {
    const applied = state.filters.get(key);
    if (applied !== null && !state.taxonomy[kind].some((item) => String(item.id) === applied)) { state.filters.delete(key); state.page = 1; }
    const current = state.filters.get(key) || '';
    const label = (x) => `${kind === 'categories' ? fullName(x.id, x.name) : x.name}${x.kind === 'income' ? ' (ingrés)' : ''}`;
    const items = kind === 'categories' || kind === 'groups'
      ? [...state.taxonomy[kind]].map((x) => ({ ...x, name: label(x) })).sort((x, y) => (x.kind > y.kind) - (x.kind < y.kind) || x.name.localeCompare(y.name, 'ca'))
      : state.taxonomy[kind];
    options($(id), items, key === 'not_tag' ? 'Cap' : kind === 'accounts' || kind === 'groups' || kind === 'vehicles' ? 'Tots' : 'Totes', current, true);
  }
  $('filter-vehicle-wrap').hidden = !state.taxonomy.vehicles.length;
  state.comparison = state.comparison.filter((id) => state.taxonomy.categories.some((c) => c.id === id));
  const fieldset = $('compare-options');
  fieldset.replaceChildren(node('legend', 'sr-only', 'Categories a comparar, màxim 20'));
  const ordered = [...state.taxonomy.categories].sort((x, y) => (x.kind === 'income') - (y.kind === 'income') || fullName(x.id, x.name).localeCompare(fullName(y.id, y.name), 'ca'));
  for (const category of ordered) {
    if (category.archived && !state.comparison.includes(category.id)) continue;
    const label = node('label', 'chip'); label.style.setProperty('--cat', categoryColor(category.id));
    const input = node('input'); input.type = 'checkbox'; input.value = category.id;
    input.checked = state.comparison.includes(category.id);
    input.addEventListener('change', () => {
      if (input.checked && state.comparison.length >= 20) { input.checked = false; toast('Podeu comparar fins a 20 categories.'); return; }
      state.comparison = input.checked ? [...state.comparison, category.id] : state.comparison.filter((x) => x !== category.id);
      store.set('exppenses.compare', JSON.stringify(state.comparison));
      refresh();
    });
    label.append(input, node('span', 'dot'), node('span', '', fullName(category.id, category.name)));
    fieldset.append(label);
  }
  renderActiveFilters();
}

/* ================================================================
   Rendering: KPIs
   ================================================================ */
function renderKpis() {
  const a = state.analytics, inc = a.income;
  $('metric-total').textContent = money(a.total_cents);
  const delta = $('metric-delta'); delta.replaceChildren(); delta.className = 'kpi-detail delta';
  const prevLabel = state.previousRange ? shortPeriodLabel(...state.previousRange) : '';
  if (state.previous && state.previous.total_cents > 0) {
    const diff = a.total_cents - state.previous.total_cents;
    const pct = Math.round(Math.abs(diff) * 100 / state.previous.total_cents);
    const dir = pct === 0 ? 'same' : diff > 0 ? 'up' : 'down';
    delta.classList.add(dir);
    delta.append(node('b', '', dir === 'same' ? '= 0%' : `${dir === 'up' ? '▲' : '▼'} ${pct}%`), node('span', '', `vs ${prevLabel} (${moneyShort(state.previous.total_cents)})`));
    delta.title = `${dir === 'up' ? 'Més' : dir === 'down' ? 'Menys' : 'Igual'} que ${prevLabel}: ${money(state.previous.total_cents)}`;
  } else if (state.previous) {
    delta.append(node('span', '', `Període anterior sense despeses (${prevLabel})`));
  } else {
    delta.append(node('span', '', periodLabel(a.from, a.to)));
  }
  $('metric-income').textContent = money(inc.total_cents);
  $('metric-income-detail').textContent = inc.count ? `${number(inc.count)} ${inc.count === 1 ? 'ingrés' : 'ingressos'}` : 'Cap ingrés en aquest període';
  const balance = a.balance_cents;
  const box = $('metric-balance');
  box.textContent = `${balance > 0 ? '+' : balance < 0 ? '−' : ''}${money(Math.abs(balance))}`;
  box.className = `kpi-value ${balance > 0 ? 'pos' : balance < 0 ? 'neg' : ''}`;
  $('metric-balance-detail').textContent = !inc.total_cents ? 'Sense ingressos per comparar'
    : balance >= 0 ? `Estalvieu el ${Math.round(balance * 100 / inc.total_cents)}% dels ingressos`
    : `Gasteu ${money(-balance)} més del que entra`;
  // Daily average over elapsed days when the period includes today.
  const end = a.to > today() && a.from <= today() ? today() : a.to;
  const days = Math.max(1, dayDiff(a.from, end) + 1);
  $('metric-daily').textContent = money(Math.round(a.total_cents / days));
  $('metric-daily-detail').textContent = `${number(a.count)} ${a.count === 1 ? 'despesa' : 'despeses'} en ${number(days)} dies`;
}

/* ================================================================
   Rendering: trend chart (columns + tooltip + drill-down)
   ================================================================ */
let trendHide = null;
document.addEventListener('pointerdown', (event) => trendHide?.(event));
function niceMax(value) {
  if (value <= 0) return 1000;
  const raw = value / 4, mag = 10 ** Math.floor(Math.log10(raw)), n = raw / mag;
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  return step * 4;
}
function currentGranularity() {
  if (state.granularity) return state.granularity;
  const a = state.analytics, days = dayDiff(a.from, a.to) + 1;
  return days <= 62 ? 'daily' : days <= 1100 ? 'monthly' : 'yearly';
}
function seriesOf(side, granularity) {
  if (granularity !== 'yearly') return side[granularity];
  const years = new Map();
  for (const p of side.monthly) years.set(p.date.slice(0, 4), (years.get(p.date.slice(0, 4)) || 0) + p.total_cents);
  return [...years].map(([date, total_cents]) => ({ date, total_cents }));
}
function pointLabel(date, granularity, long = false) {
  if (granularity === 'yearly') return long ? `Any ${date}` : date;
  if (granularity === 'monthly') return capitalize(cleanMonth((long ? F.monthYear : F.monthShortYear).format(parseISO(`${date}-01`))));
  return capitalize((long ? F.weekdayLongYear : F.dayMonth).format(parseISO(date)));
}
function valuesTable(series, caption, granularity, income = null) {
  const table = node('table');
  table.append(node('caption', 'sr-only', caption));
  const thead = node('thead'); const header = node('tr');
  const cols = income ? [['Període', ''], ['Despeses', 'right'], ['Ingressos', 'right'], ['Balanç', 'right']] : [['Període', ''], ['Import', 'right']];
  for (const [name, cls] of cols) { const th = node('th', cls, name); th.scope = 'col'; header.append(th); }
  thead.append(header); table.append(thead);
  const tbody = node('tbody');
  series.forEach((p, i) => {
    const row = node('tr'); row.append(node('td', '', pointLabel(p.date, granularity, true)), node('td', 'right', money(p.total_cents)));
    if (income) row.append(node('td', 'right', money(income[i].total_cents)), node('td', 'right', money(income[i].total_cents - p.total_cents)));
    tbody.append(row);
  });
  table.append(tbody); return table;
}
function renderTrend() {
  const a = state.analytics, granularity = currentGranularity(), mode = state.series;
  for (const g of ['daily', 'monthly', 'yearly']) $(`chart-${g}`).setAttribute('aria-pressed', String(granularity === g));
  for (const b of document.querySelectorAll('[data-series]')) b.setAttribute('aria-pressed', String(b.dataset.series === mode));
  const spent = seriesOf(a, granularity), earned = seriesOf(a.income, granularity);
  const sets = mode === 'both' ? [['expense', spent], ['income', earned]] : mode === 'income' ? [['income', earned]] : [['expense', spent]];
  const box = $('trend-chart'); box.replaceChildren();
  $('trend-legend').hidden = mode !== 'both';
  $('trend-hint').hidden = !(granularity === 'yearly' && spent.length < 2);
  $('trend-values').replaceChildren(mode === 'both' ? valuesTable(spent, 'Valors exactes de l’evolució', granularity, earned)
    : valuesTable(sets[0][1], 'Valors exactes de l’evolució', granularity));
  const unit = { daily: 'Per dia', monthly: 'Per mes', yearly: 'Per any' }[granularity];
  const totalOf = (list) => list.reduce((t, p) => t + p.total_cents, 0);
  const total = sets.reduce((t, [, list]) => t + totalOf(list), 0);
  if (!total) {
    $('trend-sub').textContent = mode === 'income' ? 'Encara no hi ha ingressos en aquest període' : 'Encara no hi ha moviments en aquest període';
    box.append(node('p', 'placeholder', mode === 'income' ? 'Quan afegiu ingressos, aquí veureu com evolucionen.' : 'Quan afegiu moviments, aquí veureu com evolucionen.'));
    return;
  }
  const n = spent.length;
  const avg = mode === 'both' ? 0 : Math.round(totalOf(sets[0][1]) / n);
  $('trend-sub').textContent = mode === 'both' ? `${unit} · balanç ${money(totalOf(earned) - totalOf(spent))}` : `${unit} · mitjana ${money(avg)}`;

  const width = Math.max(280, box.clientWidth - 16), height = Math.max(200, box.clientHeight - 4);
  const left = 52, right = 8, top = 14, bottom = 28;
  const innerW = width - left - right, innerH = height - top - bottom;
  const max = niceMax(Math.max(...sets.flatMap(([, list]) => list.map((p) => p.total_cents))));
  const band = innerW / n, groups = sets.length;
  const groupW = Math.max(1, Math.min(groups * 40, band * (n > 60 ? 0.84 : 0.7)));
  const barW = Math.max(1, groupW / groups - (groups > 1 && groupW > 8 ? 1 : 0));
  const y = (v) => top + innerH - (v / max) * innerH;
  const svg = svgNode('svg', { viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': `Evolució ${unit.toLowerCase()}. Valors a la taula desplegable.` });
  for (let i = 0; i <= 4; i++) {
    const v = max * i / 4, py = y(v);
    svg.append(svgNode('line', { x1: left, x2: width - right, y1: py, y2: py, class: 'grid-line' }));
    svg.append(svgNode('text', { x: left - 8, y: py + 4, 'text-anchor': 'end', class: 'axis-label' }, i === 0 ? '0' : moneyShort(v)));
  }
  const bars = Array.from({ length: n }, () => []);
  sets.forEach(([kind, list], g) => list.forEach((p, i) => {
    const h = Math.max(p.total_cents ? 2 : 0, (p.total_cents / max) * innerH);
    const x = left + i * band + (band - groupW) / 2 + g * (groupW / groups);
    const rect = svgNode('rect', { x, y: top + innerH - h, width: barW, height: h, rx: Math.min(4, barW / 2), class: `bar ${kind}` });
    svg.append(rect); bars[i].push(rect);
  }));
  if (avg && n > 1) svg.append(svgNode('line', { x1: left, x2: width - right, y1: y(avg), y2: y(avg), class: 'avg-line' }));
  const every = Math.max(1, Math.ceil(n / Math.floor(innerW / (granularity === 'daily' ? 48 : 56))));
  for (let i = 0; i < n; i += every) {
    const p = spent[i];
    let label;
    if (granularity === 'daily') { const d = parseISO(p.date); label = d.getDate() === 1 || i === 0 ? cleanMonth(F.dayMonth.format(d)) : String(d.getDate()); }
    else if (granularity === 'monthly') { const d = parseISO(`${p.date}-01`); label = cleanMonth(d.getMonth() === 0 || i === 0 ? F.monthShortYear.format(d) : F.monthShort.format(d)); }
    else label = p.date;
    svg.append(svgNode('text', { x: left + i * band + band / 2, y: height - 8, 'text-anchor': 'middle', class: 'axis-label' }, label));
  }
  const hit = svgNode('rect', { x: left, y: top, width: innerW, height: innerH + bottom, class: 'hit' });
  svg.append(hit);
  const tip = node('div', 'tooltip'); tip.hidden = true;
  let active = -1, armed = false, pointerType = 'mouse';
  const show = (event) => {
    const rect = svg.getBoundingClientRect();
    const px = (event.clientX - rect.left) * (width / rect.width);
    const i = Math.min(n - 1, Math.max(0, Math.floor((px - left) / band)));
    if (i !== active) { bars[active]?.forEach((b) => b.classList.remove('active')); active = i; bars[i].forEach((b) => b.classList.add('active')); }
    svg.classList.add('hovering');
    const parts = [node('small', '', pointLabel(spent[i].date, granularity, true))];
    if (mode === 'both') {
      for (const [label, v] of [['Despeses', spent[i].total_cents], ['Ingressos', earned[i].total_cents], ['Balanç', earned[i].total_cents - spent[i].total_cents]]) {
        const row = node('span', 'row'); row.append(node('span', '', label), node('b', '', money(v))); parts.push(row);
      }
    } else parts.push(node('strong', '', money(sets[0][1][i].total_cents)));
    parts.push(node('small', '', pointerType === 'mouse' ? 'Feu clic per veure’n el detall' : 'Toqueu de nou per veure’n el detall'));
    tip.replaceChildren(...parts);
    tip.hidden = false;
    const cx = (left + i * band + band / 2) * (rect.width / width);
    const tw = tip.offsetWidth;
    const peak = Math.max(...sets.map(([, list]) => list[i].total_cents));
    tip.style.left = `${Math.min(rect.width - tw / 2, Math.max(tw / 2, cx)) + 4}px`;
    tip.style.top = `${Math.max(0, y(peak) * (rect.height / height) - tip.offsetHeight - 10)}px`;
  };
  const hide = () => { svg.classList.remove('hovering'); bars[active]?.forEach((b) => b.classList.remove('active')); active = -1; tip.hidden = true; };
  hit.addEventListener('pointermove', (event) => { if (event.pointerType === 'mouse') { pointerType = 'mouse'; show(event); } });
  hit.addEventListener('pointerdown', (event) => {
    pointerType = event.pointerType || 'mouse';
    const before = active; show(event);
    // On touch, the first tap shows the value; a second tap on the same bar opens it.
    armed = pointerType === 'mouse' || before === active;
  });
  hit.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') hide(); });
  trendHide = (event) => { if (!svg.contains(event.target)) hide(); };
  hit.addEventListener('click', () => {
    if (!armed) return;
    const p = spent[active]; if (!p) return;
    const clamp = (from, to) => [from < a.from ? a.from : from, to > a.to ? a.to : to];
    if (granularity === 'yearly') setPeriod(...clamp(`${p.date}-01-01`, `${p.date}-12-31`));
    else if (granularity === 'monthly') setPeriod(...clamp(`${p.date}-01`, monthEnd(`${p.date}-01`)));
    else { setDates(p.date, p.date); apply(); setView('ledger'); }
  });
  box.append(svg, tip);
}

/* ================================================================
   Rendering: categories (donut + interactive legend)
   ================================================================ */
function renderCategories() {
  const a = state.analytics, side = state.catKind === 'income' ? a.income : a;
  for (const b of document.querySelectorAll('[data-catkind]')) b.setAttribute('aria-pressed', String(b.dataset.catkind === state.catKind));
  const list = $('category-list'), donut = $('donut'); list.replaceChildren(); donut.replaceChildren();
  const crumb = $('category-crumb'); crumb.replaceChildren(); crumb.hidden = true;
  if (state.catGroup && !state.taxonomy.groups.some((g) => g.id === state.catGroup && g.kind === state.catKind)) state.catGroup = null;
  // Top level: groups (sum of their categories) plus categories without a group. Inside a group: its categories.
  let items;
  if (state.catGroup) {
    items = side.categories.filter((c) => c.group_id === state.catGroup).map((c) => ({ type: 'category', id: c.id, name: c.name, total_cents: c.total_cents, color: categoryColor(c.id) }));
  } else {
    const groups = new Map();
    items = [];
    for (const c of side.categories) {
      if (!c.group_id) { items.push({ type: 'category', id: c.id, name: c.name, total_cents: c.total_cents, color: categoryColor(c.id) }); continue; }
      if (!groups.has(c.group_id)) {
        const g = state.taxonomy.groups.find((x) => x.id === c.group_id);
        const item = { type: 'group', id: c.group_id, name: g?.name || 'Grup', total_cents: 0, color: groupColor(c.group_id), children: 0 };
        groups.set(c.group_id, item); items.push(item);
      }
      const item = groups.get(c.group_id); item.total_cents += c.total_cents; item.children++;
    }
  }
  items.sort((x, y) => y.total_cents - x.total_cents);
  const total = items.reduce((t, i) => t + i.total_cents, 0);
  if (state.catGroup) {
    const g = state.taxonomy.groups.find((x) => x.id === state.catGroup);
    const back = node('button', 'text-button', '← Totes'); back.type = 'button';
    back.addEventListener('click', () => { state.catGroup = null; renderCategories(); });
    const title = node('span', 'crumb-title'); title.append(iconBox(groupColor(g.id), g.name), node('span', '', `${g.name} · ${money(total)}`));
    const selectedGroup = state.filters.get('group') === String(g.id);
    const filter = node('button', 'chip', selectedGroup ? 'Treu el filtre' : 'Filtra'); filter.type = 'button';
    filter.addEventListener('click', () => { $('filter-group').value = selectedGroup ? '' : String(g.id); $('filter-category').value = ''; apply({ keepGranularity: true }); });
    crumb.append(back, title, filter); crumb.hidden = false;
  }
  if (!items.length) { list.append(node('li', 'placeholder', state.catKind === 'income' ? 'Encara no hi ha ingressos en aquest període.' : 'Encara no hi ha despeses en aquest període.')); donut.hidden = true; return; }
  donut.hidden = false;
  const r = 70, C = 2 * Math.PI * r;
  const svg = svgNode('svg', { viewBox: '0 0 176 176' });
  const track = svgNode('circle', { cx: 88, cy: 88, r, class: 'track' });
  track.style.stroke = 'var(--surface-3)'; svg.append(track);
  const center = node('div', 'donut-center');
  const baseLabel = state.catGroup ? state.taxonomy.groups.find((x) => x.id === state.catGroup)?.name : state.catKind === 'income' ? 'Ingressos' : 'Despeses';
  const centerValue = node('strong', '', moneyShort(total)), centerLabel = node('span', '', baseLabel);
  center.append(centerValue, centerLabel);
  const segments = [];
  let offset = 0;
  const gap = items.length > 1 ? 1.5 : 0;
  for (const item of items) {
    const len = item.total_cents / total * C;
    const seg = svgNode('circle', { cx: 88, cy: 88, r, class: 'seg', 'stroke-dasharray': `${Math.max(0.5, len - gap)} ${C}`, 'stroke-dashoffset': -offset });
    seg.style.stroke = item.color;
    svg.append(seg); segments.push([item, seg]); offset += len;
  }
  donut.append(svg, center);
  const highlight = (item) => {
    svg.classList.toggle('hovering', !!item);
    for (const [it, seg] of segments) seg.classList.toggle('active', it === item);
    centerValue.textContent = moneyShort(item ? item.total_cents : total);
    centerLabel.textContent = item ? item.name : baseLabel;
  };
  const selected = state.filters.get('category'), selectedGroup = state.filters.get('group');
  for (const item of items) {
    const li = node('li');
    const row = node('button', `cat-row${item.type === 'group' ? ' is-group' : ''}`); row.type = 'button';
    row.style.setProperty('--cat', item.color);
    const isSelected = item.type === 'group' ? selectedGroup === String(item.id) : selected === String(item.id);
    row.setAttribute('aria-pressed', String(isSelected));
    const pct = item.total_cents * 100 / total;
    row.setAttribute('aria-label', `${item.name}: ${money(item.total_cents)}, ${Math.round(pct)}%. ${item.type === 'group' ? 'Mostra les categories del grup' : isSelected ? 'Treu el filtre' : 'Filtra per aquesta categoria'}`);
    const bar = node('span', 'bar-track'), fill = node('span', 'bar-fill'); fill.style.width = `${Math.max(1, pct)}%`; bar.append(fill);
    const name = node('span', 'name'); name.append(node('span', '', item.name), node('span', 'pct', `${pct < 1 ? '<1' : Math.round(pct)}%`));
    if (item.type === 'group') name.append(node('span', 'chev', '›'));
    row.append(iconBox(item.color, item.name), name, node('span', 'amount', money(item.total_cents)), bar);
    row.addEventListener('pointerenter', () => highlight(item));
    row.addEventListener('pointerleave', () => highlight(null));
    row.addEventListener('focus', () => highlight(item));
    row.addEventListener('blur', () => highlight(null));
    row.addEventListener('click', () => {
      if (item.type === 'group') { state.catGroup = item.id; renderCategories(); }
      else toggleCategoryFilter(item.id);
    });
    li.append(row); list.append(li);
  }
}

/* ================================================================
   Rendering: comparison
   ================================================================ */
function renderComparison() {
  const box = $('compare-chart'); box.replaceChildren();
  const items = state.analytics.comparison;
  if (!items.length) { box.append(node('p', 'muted', 'Trieu les categories que voleu comparar (per exemple, els subministraments).')); return; }
  const grid = node('div', 'comparison-grid');
  const max = Math.max(1, ...items.flatMap((c) => c.monthly.map((m) => m.total_cents)));
  for (const c of items) {
    const card = node('article', 'comparison-card'); card.style.setProperty('--cat', categoryColor(c.id));
    const h3 = node('h3'); h3.append(node('span', 'dot'), node('span', '', c.name));
    const months = c.monthly.length;
    card.append(h3, node('strong', '', money(c.total_cents)), node('p', 'sub', months > 1 ? `${money(Math.round(c.total_cents / months))} / mes de mitjana` : `${state.analytics.total_cents ? Math.round(c.total_cents * 100 / state.analytics.total_cents) : 0}% del total del període`));
    if (months === 1) { grid.append(card); continue; }
    const W = 240, H = 64, band = W / months, bw = Math.max(1, Math.min(28, band * 0.7));
    const svg = svgNode('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `${c.name}, totals mensuals amb escala comuna. Valors a la taula.` });
    c.monthly.forEach((m, i) => {
      const h = m.total_cents ? Math.max(2, m.total_cents / max * (H - 2)) : 2;
      const rect = svgNode('rect', { x: i * band + (band - bw) / 2, y: H - h, width: bw, height: h, rx: 1.5, class: m.total_cents ? '' : 'zero' });
      rect.append(svgNode('title', {}, `${pointLabel(m.date, 'monthly', true)}: ${money(m.total_cents)}`)); svg.append(rect);
    });
    const axis = node('div', 'axis');
    axis.append(node('span', '', pointLabel(c.monthly[0].date, 'monthly')));
    if (months > 1) axis.append(node('span', '', pointLabel(c.monthly[months - 1].date, 'monthly')));
    const details = node('details'); details.append(node('summary', '', 'Valors mensuals'));
    const scroll = node('div', 'values-scroll'); scroll.append(valuesTable(c.monthly, `Despeses mensuals: ${c.name}`, 'monthly')); details.append(scroll);
    card.append(svg, axis, details); grid.append(card);
  }
  box.append(grid);
}

/* ================================================================
   Rendering: cars (cost per vehicle, km per year from yearly odometer readings)
   ================================================================ */
function calendarYear(from, to) { return from.endsWith('-01-01') && to === `${from.slice(0, 4)}-12-31` ? Number(from.slice(0, 4)) : null; }
function renderCars() {
  const vehicles = state.taxonomy.vehicles || [];
  const card = $('cars-card'), body = $('cars-body');
  card.hidden = !vehicles.length; body.replaceChildren();
  if (!vehicles.length) return;
  const a = state.analytics, year = calendarYear(a.from, a.to), current = Number(today().slice(0, 4));
  const spent = new Map(a.vehicles.map((v) => [v.id, v]));
  $('cars-sub').textContent = year ? `Any ${year}: despesa, quilòmetres i cost per km` : 'Quant costa cada cotxe en aquest període';
  const shown = vehicles.filter((v) => !v.archived || spent.has(v.id));
  const grid = node('div', 'car-grid');
  for (const v of shown) {
    const data = spent.get(v.id) || { total_cents: 0, count: 0, categories: [] };
    const article = node('article', 'car-card'); article.style.setProperty('--cat', vehicleColor(v.id));
    const head = node('div', 'car-head');
    const title = node('h3'); title.append(iconBox(vehicleColor(v.id), 'cotxe'), node('span', '', v.name));
    const filtered = state.filters.get('vehicle') === String(v.id);
    const filter = node('button', 'chip', filtered ? 'Treu el filtre' : 'Filtra'); filter.type = 'button';
    filter.addEventListener('click', () => { $('filter-vehicle').value = filtered ? '' : String(v.id); apply({ keepGranularity: true }); });
    head.append(title, filter);
    article.append(head, node('strong', '', money(data.total_cents)), node('p', 'sub', data.count ? `${number(data.count)} ${data.count === 1 ? 'despesa' : 'despeses'}` : 'Cap despesa en aquest període'));
    if (year) {
      const start = v.odometer[year], end = v.odometer[year + 1];
      const km = start != null && end != null ? end - start : null;
      const line = node('p', 'car-km');
      if (km !== null && km > 0) {
        line.append(node('b', '', `${number(km)} km`), node('span', '', ` · ${new Intl.NumberFormat('ca-ES', { style: 'currency', currency: state.me?.currency || 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 3 }).format(data.total_cents / 100 / km)}/km`));
      } else if (start == null) line.textContent = `Falta el quilometratge a 1 de gener de ${year}`;
      else line.textContent = year + 1 > current ? `Inici: ${number(start)} km · els km de ${year} sortiran amb la lectura de gener de ${year + 1}` : `Falta el quilometratge a 1 de gener de ${year + 1}`;
      article.append(line);
    }
    if (data.categories.length) {
      const rows = node('ul', 'car-rows');
      for (const c of [...data.categories].sort((x, y) => y.total_cents - x.total_cents)) {
        const li = node('li'); const pct = data.total_cents ? c.total_cents * 100 / data.total_cents : 0;
        const bar = node('span', 'bar-track'), fill = node('span', 'bar-fill'); fill.style.width = `${Math.max(1, pct)}%`; bar.append(fill);
        li.append(node('span', 'name', `${categoryIcon(c.name)} ${c.name}`), node('span', 'amount', money(c.total_cents)), bar);
        rows.append(li);
      }
      article.append(rows);
    }
    grid.append(article);
  }
  body.append(grid);
  // Car-group spending that nobody assigned to a vehicle.
  const cars = carGroupIds();
  const carTotal = a.categories.filter((c) => c.group_id && cars.has(c.group_id)).reduce((t, c) => t + c.total_cents, 0);
  const carCats = new Set(a.categories.filter((c) => c.group_id && cars.has(c.group_id)).map((c) => c.id));
  const assigned = a.vehicles.reduce((t, v) => t + v.categories.filter((c) => carCats.has(c.id)).reduce((s2, c) => s2 + c.total_cents, 0), 0);
  if (carTotal - assigned > 0) body.append(node('p', 'field-help car-note', `${money(carTotal - assigned)} de despeses del grup Cotxe no tenen cap vehicle assignat. Obriu-les i trieu-ne el cotxe.`));
}

/* ================================================================
   Odometer: one reading per car and year (around 1 January)
   ================================================================ */
let odometerPrompt = false, odometerSaved = false;
function renderOdometerFields() {
  const year = Number($('odometer-year').value), box = $('odometer-fields'); box.replaceChildren();
  for (const v of state.taxonomy.vehicles) {
    if (v.archived && v.odometer[year] == null) continue;
    const label = node('label');
    const prev = v.odometer[year - 1];
    label.append(node('span', '', `${v.name}${v.archived ? ' · arxivat' : ''}`));
    const wrap = node('span', 'amount-input');
    const input = node('input'); input.inputMode = 'numeric'; input.autocomplete = 'off'; input.dataset.vehicle = v.id;
    input.value = v.odometer[year] != null ? String(v.odometer[year]) : ''; input.placeholder = prev != null ? String(prev) : '0';
    wrap.append(input, node('span', '', 'km')); label.append(wrap);
    if (prev != null) label.append(node('span', 'field-help', `1 de gener de ${year - 1}: ${number(prev)} km`));
    box.append(label);
  }
  if (!box.children.length) box.append(node('p', 'field-help', 'Encara no hi ha cap vehicle. Afegiu-ne a Ajustos › Vehicles.'));
}
function openOdometer(year = Number(today().slice(0, 4)), { prompt = false } = {}) {
  if (!state.taxonomy || state.pending) return;
  odometerPrompt = prompt; odometerSaved = false;
  const current = Number(today().slice(0, 4)), select = $('odometer-year'); select.replaceChildren();
  for (let y = current; y >= current - 15; y--) { const o = node('option', '', String(y)); o.value = y; select.append(o); }
  select.value = String(Math.min(current, year));
  $('odometer-intro').textContent = prompt ? `Bon any! Apunteu els quilòmetres que marca cada cotxe a l’inici de ${current}. Amb la lectura de l’any passat veureu els km fets i el cost per km.`
    : 'Un cop l’any, apunteu els quilòmetres que marca cada cotxe. Amb dues lectures seguides veureu els km fets i el cost per km.';
  $('odometer-later').hidden = !prompt;
  formError('odometer-error', ''); renderOdometerFields();
  $('odometer-dialog').showModal();
}
$('odometer-year').addEventListener('change', () => { formError('odometer-error', ''); renderOdometerFields(); });
$('odometer-open').addEventListener('click', () => { const y = state.analytics && calendarYear(state.analytics.from, state.analytics.to); openOdometer(y || undefined); });
$('odometer-later').addEventListener('click', () => $('odometer-dialog').close());
$('odometer-dialog').addEventListener('close', () => { if (odometerPrompt && !odometerSaved) store.set('exppenses.odometer.snooze', addDays(today(), 7)); odometerPrompt = false; });
$('odometer-form').addEventListener('submit', async (event) => {
  event.preventDefault(); if (state.pending) return;
  formError('odometer-error', '');
  const year = Number($('odometer-year').value), changes = [];
  try {
    for (const input of document.querySelectorAll('#odometer-fields input')) {
      const v = state.taxonomy.vehicles.find((x) => String(x.id) === input.dataset.vehicle);
      const raw = input.value.replace(/[\s.]/g, ''), old = v.odometer[year];
      if (!raw) { if (old != null) changes.push([v, null]); continue; }
      if (!/^\d{1,8}$/.test(raw) || Number(raw) > 10000000) throw new Error(`${v.name}: introduïu els quilòmetres en números enters (per exemple, 128450).`);
      const km = Number(raw), prev = v.odometer[year - 1], next = v.odometer[year + 1];
      if (prev != null && km < prev) throw new Error(`${v.name}: ${number(km)} km és menys que a l’inici de ${year - 1} (${number(prev)} km).`);
      if (next != null && km > next) throw new Error(`${v.name}: ${number(km)} km és més que a l’inici de ${year + 1} (${number(next)} km).`);
      if (km !== old) changes.push([v, km]);
    }
    setPending(true);
    for (const [v, km] of changes) await api(`/api/vehicles/${v.id}/odometer/${year}`, 'PUT', { km });
    odometerSaved = true; $('odometer-dialog').close();
    toast(changes.length ? 'Quilometratge desat' : 'Sense canvis');
    if (changes.length) await reloadAll();
  } catch (error) { formError('odometer-error', error.message); }
  finally { setPending(false); }
});
function maybePromptOdometer() {
  const year = Number(today().slice(0, 4));
  if (today().slice(5) > '03-31') return; // only January–March
  const active = (state.taxonomy?.vehicles || []).filter((v) => !v.archived);
  if (!active.length || active.every((v) => v.odometer[year] != null)) return;
  const snooze = store.get('exppenses.odometer.snooze');
  if (snooze && snooze > today()) return;
  if (document.querySelector('dialog[open]')) return;
  openOdometer(year, { prompt: true });
}

/* ================================================================
   Rendering: transactions
   ================================================================ */
// A transfer row is one side of a transfer: from → to. With an account filter it shows that account's sign.
function transferSides(e) { return e.kind === 'expense' ? [e.account, e.transfer_account] : [e.transfer_account, e.account]; }
function transferItem(expense, { showDate = false } = {}) {
  const li = node('li');
  const button = node('button', 'tx'); button.type = 'button';
  const [from, to] = transferSides(expense), title = expense.description || 'Transferència';
  const perAccount = !!state.filters.get('account'), incoming = expense.kind === 'income';
  button.setAttribute('aria-label', `Transferència de ${from} a ${to}: ${money(expense.amount_cents)}, ${F.full.format(parseISO(expense.date))}. Obre per editar`);
  const main = node('span', 'tx-main'); main.append(node('span', 'tx-title', title));
  const meta = node('span', 'tx-meta'); const parts = [];
  parts.push(`${from} → ${to}`);
  if (expense.description) parts.unshift('Transferència');
  parts.forEach((part, i) => { if (i) meta.append(node('span', 'sep', '·')); meta.append(node('span', part.includes('→') ? 'shrink' : '', part)); });
  main.append(meta);
  if (expense.notes) main.append(node('span', 'tx-note', expense.notes));
  const amount = perAccount ? `${incoming ? '+' : '−'}${money(expense.amount_cents)}` : money(expense.amount_cents);
  button.append(iconBox('var(--accent)', '⇄'), main, amountNode(`tx-amount ${perAccount ? (incoming ? 'income' : 'transfer-out') : 'transfer'}`, amount, expense, showDate));
  button.addEventListener('click', () => openExpense(expense));
  li.append(button); return li;
}
// With showDate (lists not grouped by day), the date sits under the amount so the meta line stays short.
function amountNode(cls, text, expense, showDate) {
  const box = node('span', cls, text);
  if (showDate) { const d = parseISO(expense.date); box.append(node('span', 'tx-date', (d.getFullYear() === new Date().getFullYear() ? F.dayMonth : F.dayMonthYear).format(d))); }
  return box;
}
function memberName(login) {
  return state.me.members.find((member) => member.login === login)?.name || login;
}
function expenseItem(expense, { showDate = false } = {}) {
  if (expense.transfer_id) return transferItem(expense, { showDate });
  const li = node('li');
  const button = node('button', 'tx'); button.type = 'button';
  const title = expense.description || expense.category;
  button.setAttribute('aria-label', `${expense.kind === 'income' ? 'Ingrés' : 'Despesa'}: ${title}, ${money(expense.amount_cents)}, ${F.full.format(parseISO(expense.date))}. Obre per editar`);
  const main = node('span', 'tx-main');
  main.append(node('span', 'tx-title', title));
  const meta = node('span', 'tx-meta');
  // Without a description, the category becomes the title.
  // The category path is the part that gives way when the line is too long for the screen.
  const metaParts = [[expense.description ? (expense.group ? `${expense.group} › ${expense.category}` : expense.category) : expense.group, 'shrink'], [expense.vehicle ? `🚗 ${expense.vehicle}` : ''], [expense.account]].filter(([part]) => part);
  if (expense.created_by) metaParts.push([`✎ ${memberName(expense.created_by)}`]);
  metaParts.forEach(([part, cls = ''], i) => { if (i) meta.append(node('span', 'sep', '·')); meta.append(node('span', cls, part)); });
  for (const tag of expense.tag_names) meta.append(node('span', 'tag', `#${tag}`));
  main.append(meta);
  if (expense.notes) main.append(node('span', 'tx-note', expense.notes));
  const income = expense.kind === 'income';
  button.append(catIcon(expense.category_id, expense.category), main, amountNode(`tx-amount${income ? ' income' : ''}`, `${income ? '+' : ''}${money(expense.amount_cents)}`, expense, showDate));
  button.addEventListener('click', () => openExpense(expense));
  li.append(button);
  return li;
}
function renderLatest() {
  const list = $('latest-list'); list.replaceChildren();
  if (!state.latest.length) {
    const li = node('li', 'tx-empty');
    li.append(document.createTextNode('Cap moviment en aquest període. '));
    const add = node('button', 'text-button', 'Afegiu-ne un'); add.type = 'button'; add.addEventListener('click', () => openExpense());
    li.append(add); list.append(li); return;
  }
  for (const e of state.latest) list.append(expenseItem(e, { showDate: true }));
}
function renderLedger() {
  const list = $('expense-rows'); list.replaceChildren();
  const byDate = state.sort.startsWith('date:');
  const dayTotals = new Map((state.analytics?.daily || []).map((p) => [p.date, p.total_cents]));
  const dayIncome = new Map((state.analytics?.income.daily || []).map((p) => [p.date, p.total_cents]));
  let lastDate = null;
  for (const expense of state.rows) {
    if (byDate && expense.date !== lastDate) {
      lastDate = expense.date;
      const d = parseISO(expense.date);
      const header = node('li', 'tx-day');
      const label = expense.date === today() ? 'Avui' : expense.date === addDays(today(), -1) ? 'Ahir' : (d.getFullYear() === new Date().getFullYear() ? F.weekdayLong : F.weekdayLongYear).format(d);
      header.append(node('span', '', label));
      const parts = [];
      if (dayTotals.get(expense.date)) parts.push(money(dayTotals.get(expense.date)));
      if (dayIncome.get(expense.date)) parts.push(`+${money(dayIncome.get(expense.date))}`);
      header.append(node('span', '', parts.join(' · ')));
      list.append(header);
    }
    list.append(expenseItem(expense, { showDate: !byDate }));
  }
  $('empty-state').hidden = state.count !== 0;
  $('pagination').hidden = state.count <= 25 && state.limit === 25;
  $('ledger-count').textContent = number(state.count);
  const start = state.count ? (state.page - 1) * state.limit + 1 : 0;
  const total = state.analytics ? ` · gastat ${money(state.analytics.total_cents)}${state.analytics.income.total_cents ? ` · ingressat ${money(state.analytics.income.total_cents)}` : ''}` : '';
  $('results-label').textContent = state.count ? `${periodLabel(state.filters.get('from'), state.filters.get('to'))} · ${number(start)}–${number(Math.min(state.page * state.limit, state.count))} de ${number(state.count)}${total}` : periodLabel(state.filters.get('from'), state.filters.get('to'));
  $('page-label').textContent = `${state.page} / ${Math.max(1, Math.ceil(state.count / state.limit))}`;
  $('previous').disabled = state.page <= 1;
  $('next').disabled = state.page * state.limit >= state.count;
}

/* ================================================================
   Data loading
   ================================================================ */
function setBusy(busy) {
  $('dashboard').setAttribute('aria-busy', String(busy));
  document.querySelector('.ledger-card').setAttribute('aria-busy', String(busy));
}
async function refresh() {
  const revision = ++state.revision; state.loading = true; setBusy(true);
  $('export').disabled = true; $('previous').disabled = true; $('next').disabled = true;
  try {
    const from = state.filters.get('from'), to = state.filters.get('to');
    const previousRange = shiftRange(from, to, -1);
    const previousOk = previousRange[0] >= '1900-01-01';
    const [list, analytics, previous, latest] = await Promise.all([
      api(`/api/expenses?${query()}`),
      api(`/api/analytics?${query()}`),
      previousOk ? api(`/api/analytics?${query({ compare: false, range: previousRange, limit: 1 })}`).catch(() => null) : Promise.resolve(null),
      api(`/api/expenses?${query({ page: 1, limit: 5, sort: 'date:desc', compare: false })}`),
    ]);
    if (revision !== state.revision) return;
    const pages = Math.max(1, Math.ceil(list.count / state.limit));
    if (state.page > pages) { state.page = pages; return refresh(); }
    Object.assign(state, { rows: list.items, count: list.count, analytics, previous, previousRange: previousOk ? previousRange : null, latest: latest.items });
    renderKpis(); renderTrend(); renderCategories(); renderCars(); renderComparison(); renderLatest(); renderLedger();
    $('export').disabled = false; notice('');
  } catch (error) {
    if (revision !== state.revision) return;
    // Never present previous results as if they belonged to the new query.
    Object.assign(state, { rows: [], latest: [], analytics: null, previous: null });
    for (const id of ['metric-total', 'metric-income', 'metric-balance', 'metric-daily']) $(id).textContent = '—';
    for (const id of ['metric-delta', 'metric-income-detail', 'metric-balance-detail', 'metric-daily-detail']) $(id).textContent = 'Dades no disponibles';
    $('expense-rows').replaceChildren(); $('latest-list').replaceChildren(); $('empty-state').hidden = true;
    $('ledger-count').textContent = '—'; $('results-label').textContent = 'No s’han pogut carregar els moviments.';
    $('trend-chart').replaceChildren(node('p', 'placeholder', 'Dades no disponibles.')); $('donut').replaceChildren();
    $('category-list').replaceChildren(); $('compare-chart').replaceChildren(); $('cars-body').replaceChildren(); $('trend-values').replaceChildren();
    notice(error.message, true);
  } finally {
    if (revision === state.revision) { state.loading = false; setBusy(false); }
  }
}
async function reloadAll() {
  try {
    state.taxonomy = visibleTaxonomy(await api('/api/taxonomy'));
    renderTaxonomyFilters();
    if ($('settings-dialog').open) renderSettings();
    await refresh();
  } catch (error) { notice(error.message, true); }
}

/* ================================================================
   Views
   ================================================================ */
function setView(view, { scroll = true } = {}) {
  state.view = view === 'ledger' ? 'ledger' : 'overview';
  document.body.dataset.view = state.view;
  for (const section of document.querySelectorAll('[data-section]')) section.hidden = section.dataset.section !== state.view;
  for (const link of document.querySelectorAll('.nav-item[data-view]')) {
    if (link.dataset.view === state.view) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
  const hash = state.view === 'ledger' ? '#moviments' : '#resum';
  if (location.hash !== hash) history.replaceState(null, '', hash);
  if (scroll) window.scrollTo({ top: 0, behavior: 'instant' });
}
const viewFromHash = () => (location.hash === '#moviments' || location.hash === '#ledger' ? 'ledger' : 'overview');

/* ================================================================
   Expense dialog
   ================================================================ */
function formKind() { return document.querySelector('#edit-kind input:checked')?.value || 'expense'; }
function syncFormKind(currentCategory = '') {
  const kind = formKind(), editing = state.editing;
  const transfer = kind === 'transfer';
  $('expense-dialog').classList.toggle('is-income', kind === 'income');
  $('expense-dialog').classList.toggle('is-transfer', transfer);
  const nouns = { expense: ['Editeu la despesa', 'Nova despesa'], income: ['Editeu l’ingrés', 'Nou ingrés'], transfer: ['Editeu la transferència', 'Nova transferència'] }[kind];
  $('expense-title').textContent = editing ? nouns[0] : nouns[1];
  $('edit-description').placeholder = { expense: 'Per exemple, la compra de la setmana', income: 'Per exemple, la nòmina de novembre', transfer: 'Per exemple, estalvi del mes' }[kind];
  $('edit-category-field').hidden = transfer; $('edit-tags-field').hidden = transfer; $('edit-to-field').hidden = !transfer;
  $('edit-account-legend').textContent = transfer ? 'Des de' : 'Compte';
  if (transfer) { syncToAccount(); $('edit-category').replaceChildren(); syncVehicleField(); return; }
  const selected = currentCategory || document.querySelector('#edit-category input:checked')?.value || '';
  const categories = state.taxonomy.categories.filter((c) => (c.kind || 'expense') === kind);
  const current = categories.some((c) => String(c.id) === String(selected)) ? selected : '';
  // Open on the group of the chosen category (editing), otherwise on the top level.
  const chosen = categories.find((c) => String(c.id) === String(current));
  renderCategoryPicker(current, chosen?.group_id || null);
}
function syncToAccount(current) {
  const from = document.querySelector('#edit-account input:checked')?.value;
  const chosen = current ?? document.querySelector('#edit-to-account input:checked')?.value;
  const active = state.taxonomy.accounts.filter((a) => !a.archived || String(a.id) === String(chosen));
  const fallback = active.find((a) => String(a.id) !== String(from) && !a.archived)?.id ?? '';
  choiceChips($('edit-to-account'), 'to_account_id', active, chosen && String(chosen) !== String(from) ? chosen : fallback, true);
}
$('edit-account').addEventListener('change', () => { if (formKind() === 'transfer') syncToAccount(); });
// Two levels: the top shows the big groups (Casa, Cotxe…) and the loose categories;
// tapping a group hides everything else and shows only its categories.
function renderCategoryPicker(current, openGroup) {
  const kind = formKind();
  const categories = state.taxonomy.categories.filter((c) => (c.kind || 'expense') === kind);
  const visibleOf = (list) => list.filter((c) => !c.archived || String(c.id) === String(current));
  const chosen = categories.find((c) => String(c.id) === String(current));
  const box = $('edit-category'); box.replaceChildren();
  const groups = state.taxonomy.groups.filter((g) => g.kind === kind && visibleOf(categories.filter((c) => c.group_id === g.id)).length).sort((x, y) => x.name.localeCompare(y.name, 'ca'));
  if (openGroup && !groups.some((g) => g.id === openGroup)) openGroup = null;
  const top = node('div', 'chip-row choice-top'); top.hidden = !!openGroup;
  for (const g of groups) {
    const inside = chosen?.group_id === g.id;
    const chip = node('button', `chip group-chip${inside ? ' has-choice' : ''}`); chip.type = 'button';
    chip.style.setProperty('--cat', groupColor(g.id));
    chip.setAttribute('aria-label', `${g.name}${inside ? `, triada: ${chosen.name}` : ''}. Mostra’n les categories`);
    chip.append(node('span', 'emoji', categoryIcon(g.name)), node('span', '', inside ? `${g.name} · ${chosen.name}` : g.name), node('span', 'chev', '›'));
    chip.addEventListener('click', () => { renderCategoryPicker(document.querySelector('#edit-category input:checked')?.value || '', g.id); box.querySelector(`.choice-group[data-group="${g.id}"] input`)?.focus(); });
    top.append(chip);
    const section = node('div', 'choice-group'); section.dataset.group = g.id; section.hidden = openGroup !== g.id;
    const head = node('div', 'choice-head');
    const back = node('button', 'text-button', '← Tots els grups'); back.type = 'button';
    back.addEventListener('click', () => { renderCategoryPicker(document.querySelector('#edit-category input:checked')?.value || '', null); box.querySelector('.group-chip')?.focus(); });
    head.append(back, node('span', 'choice-title', g.name));
    const chips = node('div', 'chip-row'); choiceChips(chips, 'category_id', categories.filter((c) => c.group_id === g.id), current, true);
    section.append(head, chips); box.append(section);
  }
  const loose = categories.filter((c) => !c.group_id);
  if (visibleOf(loose).length) { const tmp = node('div'); choiceChips(tmp, 'category_id', loose, current, true); top.append(...tmp.children); }
  box.prepend(top);
  if (!top.children.length) box.replaceChildren(node('p', 'field-help', 'No hi ha categories actives d’aquest tipus. Creeu-ne a Ajustos.'));
  syncVehicleField();
}
// state.formVehicle: undefined = not chosen yet (use the default), '' = none, or a vehicle id.
function syncVehicleField() {
  const field = $('edit-vehicle-field'), box = $('edit-vehicle');
  const vehicles = (state.taxonomy.vehicles || []).filter((v) => !v.archived || String(v.id) === String(state.formVehicle));
  const category = document.querySelector('#edit-category input:checked')?.value;
  const show = formKind() === 'expense' && vehicles.length > 0 && (isCarCategory(category) || !!state.formVehicle);
  field.hidden = !show;
  if (!show) { box.replaceChildren(); return; }
  if (state.formVehicle === undefined) {
    const active = vehicles.filter((v) => !v.archived), last = store.get('exppenses.vehicle');
    state.formVehicle = active.length === 1 ? active[0].id : active.find((v) => String(v.id) === last)?.id ?? '';
  }
  choiceChips(box, 'vehicle_id', [...vehicles, { id: '', name: 'Cap' }], state.formVehicle ?? '', false);
}
$('edit-category').addEventListener('change', (event) => {
  if (event.target.closest('.choice-top')) {
    const value = event.target.value; renderCategoryPicker(value, null);
    $('edit-category').querySelector(`.choice-top input[value="${CSS.escape(value)}"]`)?.focus();
  } else syncVehicleField();
});
$('edit-vehicle').addEventListener('change', (event) => { state.formVehicle = event.target.value ? Number(event.target.value) : ''; });
for (const radio of document.querySelectorAll('#edit-kind input')) radio.addEventListener('change', () => syncFormKind());
function choiceChips(container, name, items, current, required) {
  container.replaceChildren();
  let shown = 0;
  for (const item of items) {
    if (item.archived && String(item.id) !== String(current)) continue;
    const label = node('label', 'chip');
    const input = node('input'); input.type = 'radio'; input.name = name; input.value = item.id; input.required = required;
    input.checked = String(item.id) === String(current);
    if (name === 'category_id') { label.style.setProperty('--cat', categoryColor(item.id)); label.append(input, node('span', 'emoji', categoryIcon(item.name))); }
    else label.append(input);
    label.append(node('span', '', item.name + (item.archived ? ' · arxivat' : '')));
    container.append(label); shown++;
  }
  if (!shown) container.append(node('p', 'field-help', `No hi ha ${name === 'category_id' ? 'categories' : 'comptes'} actius. Creeu-ne a Ajustos.`));
}
function openExpense(expense = null, { duplicate = false } = {}) {
  if (!state.taxonomy || state.pending) return;
  state.editing = duplicate ? null : expense;
  const editing = state.editing;
  $('expense-form').reset(); formError('expense-error', '');
  $('edit-description').value = expense?.description || '';
  $('edit-date').value = duplicate || !expense ? today() : expense.date;
  $('edit-amount').value = expense ? `${Math.floor(expense.amount_cents / 100)},${String(expense.amount_cents % 100).padStart(2, '0')}` : '';
  $('edit-notes').value = expense?.notes || '';
  const activeAccounts = state.taxonomy.accounts.filter((a) => !a.archived);
  const lastAccount = store.get('exppenses.account');
  const defaultAccount = activeAccounts.find((a) => String(a.id) === lastAccount)?.id ?? activeAccounts[0]?.id ?? '';
  const filteredCategory = state.taxonomy.categories.find((c) => String(c.id) === state.filters.get('category'));
  const filterKind = state.filters.get('kind');
  const kind = expense?.transfer_id ? 'transfer' : expense?.kind || filteredCategory?.kind || (filterKind === 'income' || filterKind === 'transfer' ? filterKind : 'expense');
  // A saved transfer stays a transfer (and a saved expense/income cannot become one): delete and recreate instead.
  for (const radio of document.querySelectorAll('#edit-kind input')) { radio.checked = radio.value === kind; radio.disabled = !!editing && (radio.value === 'transfer') !== !!editing.transfer_id; }
  state.formVehicle = expense ? (expense.vehicle_id ?? (editing ? '' : undefined)) : undefined;
  const [fromId, toId] = expense?.transfer_id ? (expense.kind === 'expense' ? [expense.account_id, expense.transfer_account_id] : [expense.transfer_account_id, expense.account_id]) : [expense?.account_id ?? defaultAccount, undefined];
  choiceChips($('edit-account'), 'account_id', state.taxonomy.accounts, fromId, true);
  $('edit-to-account').replaceChildren(); if (toId) syncToAccount(toId);
  syncFormKind(expense?.transfer_id ? '' : expense?.category_id ?? filteredCategory?.id ?? '');
  if (duplicate) $('expense-title').textContent = { expense: 'Duplica la despesa', income: 'Duplica l’ingrés', transfer: 'Duplica la transferència' }[kind];
  const tags = $('edit-tags'); tags.replaceChildren();
  for (const tag of state.taxonomy.tags) {
    const retained = expense?.tags.includes(tag.id);
    if (tag.archived && !retained) continue;
    const label = node('label', 'chip'); const input = node('input'); input.type = 'checkbox'; input.name = 'tags'; input.value = tag.id; input.checked = !!retained;
    label.append(input, node('span', '', `#${tag.name}${tag.archived ? ' · arxivada' : ''}`)); tags.append(label);
  }
  if (!tags.children.length) tags.append(node('p', 'field-help', 'Encara no hi ha etiquetes. Les podeu crear a Ajustos.'));
  $('expense-delete').hidden = !editing; $('expense-duplicate').hidden = !editing;
  const meta = $('expense-meta');
  const audit = [];
  for (const [field, label] of [['created', 'Introduït per'], ['updated', 'Última modificació:']]) {
    const login = editing?.[`${field}_by`];
    if (!login) continue;
    const who = `${memberName(login)}${login === state.me.login ? ' (vós)' : ''}`;
    const date = editing[`${field}_at`];
    audit.push(`${label} ${who}${date ? ` · ${date.replace('T', ' ').slice(0, 16)}` : ''}`);
  }
  meta.textContent = audit.join(' — ');
  meta.hidden = !audit.length;
  $('expense-dialog').showModal();
  // Do not open the phone keyboard before the person has seen the form.
  requestAnimationFrame(() => {
    if (matchMedia('(min-width: 861px)').matches) $('edit-amount').focus({ preventScroll: true });
    else $('expense-dialog').querySelector('[data-close]').focus({ preventScroll: true });
  });
}
function exactCents(raw) {
  const value = String(raw || '').trim().replace(/\s/g, '');
  if (!/^\d+([.,]\d{1,2})?$/.test(value)) throw new Error('Introduïu un import positiu amb un màxim de dos decimals, sense separadors de milers (per exemple, 12,50).');
  const [whole, fraction = ''] = value.replace(',', '.').split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (cents < 1n || cents > 10000000000n) throw new Error('L’import ha de ser entre 0,01 i 100.000.000,00.');
  return Number(cents);
}
function setPending(pending) {
  state.pending = pending; document.body.classList.toggle('busy', pending);
  for (const element of document.querySelectorAll('#expense-dialog button, #settings-dialog button, #odometer-dialog button')) element.disabled = pending;
  $('expense-save').textContent = pending ? 'Desant…' : 'Desa';
}
$('expense-form').addEventListener('submit', async (event) => {
  event.preventDefault(); if (state.pending) return;
  formError('expense-error', '');
  try {
    const form = new FormData(event.currentTarget);
    const description = String(form.get('description') || '').trim();
    const amount_cents = exactCents(form.get('amount'));
    if (!validISO(String(form.get('date') || ''))) throw new Error('Trieu una data vàlida.');
    if (formKind() === 'transfer') {
      const from = Number(form.get('account_id')), to = Number(form.get('to_account_id'));
      if (!from || !to) throw new Error(state.taxonomy.accounts.filter((a) => !a.archived).length < 2 ? 'Per fer una transferència calen dos comptes. Creeu-ne un altre a Ajustos › Comptes.' : 'Trieu el compte d’origen i el de destinació.');
      if (from === to) throw new Error('Trieu dos comptes diferents.');
      const payload = { date: form.get('date'), amount_cents, description, notes: form.get('notes'), from_account_id: from, to_account_id: to };
      const editing = state.editing;
      if (editing) payload.version = editing.transfer_version;
      setPending(true);
      await api(editing ? `/api/transfers/${editing.transfer_id}` : '/api/transfers', editing ? 'PUT' : 'POST', payload);
      $('expense-dialog').close();
      toast(editing ? 'Canvis desats' : 'Transferència desada · no compta com a despesa ni com a ingrés');
      if (!editing) state.page = 1;
      await reloadAll();
      return;
    }
    if (!form.get('category_id')) throw new Error('Trieu una categoria.');
    if (!form.get('account_id')) throw new Error('Trieu un compte.');
    const payload = { kind: formKind(), description, date: form.get('date'), amount_cents, notes: form.get('notes'), category_id: Number(form.get('category_id')), account_id: Number(form.get('account_id')), tags: form.getAll('tags').map(Number), vehicle_id: !$('edit-vehicle-field').hidden && form.get('vehicle_id') ? Number(form.get('vehicle_id')) : null };
    if (payload.tags.length > 10) throw new Error('Seleccioneu un màxim de 10 etiquetes.');
    const editing = state.editing;
    if (editing) payload.version = editing.version;
    setPending(true);
    await api(editing ? `/api/expenses/${editing.id}` : '/api/expenses', editing ? 'PUT' : 'POST', payload);
    store.set('exppenses.account', String(payload.account_id));
    if (payload.vehicle_id) store.set('exppenses.vehicle', String(payload.vehicle_id));
    $('expense-dialog').close();
    const from = state.filters.get('from'), to = state.filters.get('to');
    const noun = payload.kind === 'income' ? 'Ingrés' : 'Despesa';
    toast(editing ? 'Canvis desats' : payload.date < from || payload.date > to ? `${noun} desat (${F.dayMonthYear.format(parseISO(payload.date))}, fora del període)` : `${noun} afegit`);
    if (!editing) state.page = 1;
    await reloadAll();
  } catch (error) { formError('expense-error', error.message); $('expense-error').scrollIntoView({ block: 'nearest' }); }
  finally { setPending(false); }
});
for (const chip of document.querySelectorAll('[data-date]')) chip.addEventListener('click', () => { $('edit-date').value = addDays(today(), Number(chip.dataset.date)); });
$('expense-duplicate').addEventListener('click', () => { const e = state.editing; $('expense-dialog').close(); openExpense(e, { duplicate: true }); });

function confirmAction(title, text, action) {
  return new Promise((resolve) => {
    const dialog = $('confirm-dialog');
    $('confirm-title').textContent = title; $('confirm-text').textContent = text; $('confirm-ok').textContent = action;
    dialog.returnValue = '';
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
    $('confirm-ok').onclick = () => dialog.close('yes');
    $('confirm-cancel').onclick = () => dialog.close('no');
    dialog.showModal();
  });
}
$('expense-delete').addEventListener('click', async () => {
  if (state.pending || !state.editing) return;
  const expense = state.editing;
  if (expense.transfer_id) {
    const [from, to] = transferSides(expense);
    if (!await confirmAction('Elimineu aquesta transferència?', `${from} → ${to} · ${money(expense.amount_cents)}. S’eliminaran els dos moviments (sortida i entrada). Aquesta acció no es pot desfer.`, 'Elimina')) return;
    try { setPending(true); await api(`/api/transfers/${expense.transfer_id}`, 'DELETE', { version: expense.transfer_version }); $('expense-dialog').close(); toast('Transferència eliminada'); await reloadAll(); }
    catch (error) { formError('expense-error', error.message); }
    finally { setPending(false); }
    return;
  }
  const income = expense.kind === 'income';
  if (!await confirmAction(income ? 'Elimineu aquest ingrés?' : 'Elimineu aquesta despesa?', `${expense.description || expense.category} · ${money(expense.amount_cents)}. Aquesta acció no es pot desfer.`, 'Elimina')) return;
  try { setPending(true); await api(`/api/expenses/${expense.id}`, 'DELETE', { version: expense.version }); $('expense-dialog').close(); toast(income ? 'Ingrés eliminat' : 'Despesa eliminada'); await reloadAll(); }
  catch (error) { formError('expense-error', error.message); }
  finally { setPending(false); }
});

/* ================================================================
   Settings
   ================================================================ */
function renderSettings() {
  const kind = state.settingsKind; const list = $('taxonomy-list'); list.replaceChildren();
  for (const tab of document.querySelectorAll('#taxonomy-tabs [data-kind]')) tab.setAttribute('aria-selected', String(tab.dataset.kind === kind));
  $('taxonomy-name').placeholder = { categories: 'Nova categoria', accounts: 'Nou compte', tags: 'Nova etiqueta', groups: 'Nou grup (p. ex. Casa)', vehicles: 'Nou vehicle (p. ex. Ford Focus)' }[kind];
  $('taxonomy-help').textContent = kind === 'vehicles' ? 'Quan una despesa és del grup Cotxe, podeu triar de quin vehicle és. El quilometratge anual s’apunta des de la targeta Cotxes del resum (i l’app el demana cada gener).'
    : kind === 'groups' ? 'Un grup agrupa categories (per exemple, Casa › Llum, Aigua…). Assigneu el grup de cada categoria a la pestanya Categories. Eliminar un grup no elimina cap categoria ni moviment.'
    : 'Si un element té moviments, «Elimina» l’arxiva per conservar l’historial; el podeu reactivar quan vulgueu. Els noms de les persones i la moneda es configuren al servidor.';
  $('taxonomy-new-kind-wrap').hidden = kind !== 'categories' && kind !== 'groups';
  const kinded = kind === 'categories' || kind === 'groups';
  const order = (x) => (kinded ? (x.kind === 'income' ? 2 : 0) : 0) + Number(x.archived);
  const items = [...state.taxonomy[kind]].sort((a, b) => order(a) - order(b));
  let group = null;
  for (const item of items) {
    if (kinded && item.kind !== group) { group = item.kind; list.append(node('li', 'group', `${kind === 'groups' ? 'Grups' : 'Categories'} ${group === 'income' ? 'd’ingrés' : 'de despesa'}`)); }
    const li = node('li', item.archived ? 'archived' : '');
    if (kind === 'categories') li.append(catIcon(item.id, item.name));
    if (kind === 'groups') li.append(iconBox(groupColor(item.id), item.name));
    const name = node('input'); name.value = item.name; name.maxLength = 80; name.setAttribute('aria-label', `Nom: ${item.name}`);
    const save = node('button', 'button small primary', 'Desa'); save.type = 'button'; save.hidden = true;
    name.addEventListener('input', () => { save.hidden = name.value.trim() === item.name || !name.value.trim(); });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !save.hidden) save.click(); });
    const archive = node('button', 'button small', item.archived ? 'Reactiva' : 'Arxiva'); archive.type = 'button';
    const remove = node('button', 'button small danger', 'Elimina'); remove.type = 'button';
    save.addEventListener('click', () => mutateTaxonomy(kind, item, 'PUT', { name: name.value.trim(), archived: item.archived, version: item.version }, 'Nom desat'));
    archive.addEventListener('click', () => mutateTaxonomy(kind, item, 'PUT', { name: item.name, archived: !item.archived, version: item.version }, item.archived ? 'Reactivat' : 'Arxivat'));
    remove.addEventListener('click', async () => {
      if (await confirmAction(`Elimineu «${item.name}»?`, kind === 'groups' ? 'Les seves categories quedaran sense grup; no s’elimina cap moviment.' : 'Si té moviments associats, s’arxivarà per conservar l’historial. Si no en té, s’eliminarà.', 'Confirma')) await mutateTaxonomy(kind, item, 'DELETE', { version: item.version }, 'Fet');
    });
    li.append(name);
    if (kind === 'categories') {
      const select = node('select', 'group-select'); select.setAttribute('aria-label', `Grup de ${item.name}`);
      const none = node('option', '', 'Sense grup'); none.value = ''; select.append(none);
      for (const g of state.taxonomy.groups.filter((x) => x.kind === item.kind && (!x.archived || x.id === item.group_id))) { const o = node('option', '', g.name); o.value = g.id; select.append(o); }
      select.value = item.group_id ? String(item.group_id) : '';
      select.hidden = !state.taxonomy.groups.some((x) => x.kind === item.kind);
      select.addEventListener('change', () => mutateTaxonomy(kind, item, 'PUT', { name: item.name, archived: item.archived, version: item.version, group_id: select.value ? Number(select.value) : null }, select.value ? `Mogut a ${select.selectedOptions[0].textContent}` : 'Tret del grup'));
      li.append(select);
    }
    if (kind === 'groups') li.append(node('span', 'state', `${state.taxonomy.categories.filter((c) => c.group_id === item.id).length} cat.`));
    if (kind === 'vehicles') li.prepend(iconBox(vehicleColor(item.id), 'cotxe'));
    if (item.archived) li.append(node('span', 'state', 'Arxivat'));
    li.append(save, archive, remove); list.append(li);
  }
  if (!items.length) list.append(node('li', 'empty', 'Encara no n’hi ha cap. Creeu-ne un aquí mateix.'));
}
async function mutateTaxonomy(kind, item, method, payload, done) {
  if (state.pending) return;
  formError('settings-error', ''); setPending(true);
  try {
    await api(`/api/taxonomy/${kind}${item ? `/${item.id}` : ''}`, method, payload);
    if (!item) $('taxonomy-form').reset();
    toast(done); await reloadAll();
  } catch (error) { formError('settings-error', error.message); }
  finally { setPending(false); }
}
$('taxonomy-form').addEventListener('submit', (event) => { event.preventDefault(); const name = $('taxonomy-name').value.trim(); if (name) mutateTaxonomy(state.settingsKind, null, 'POST', state.settingsKind === 'categories' || state.settingsKind === 'groups' ? { name, kind: $('taxonomy-new-kind').value } : { name }, 'Afegit'); });
for (const tab of document.querySelectorAll('#taxonomy-tabs [data-kind]')) tab.addEventListener('click', () => { state.settingsKind = tab.dataset.kind; formError('settings-error', ''); renderSettings(); });
$('settings-open').addEventListener('click', () => { if (!state.taxonomy) return; formError('settings-error', ''); renderSettings(); $('settings-dialog').showModal(); });

/* ================================================================
   Wiring
   ================================================================ */
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => { if (!state.pending) $(button.dataset.close).close(); });
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('cancel', (event) => { if (state.pending) event.preventDefault(); });
  // Close sheets when tapping the backdrop.
  if (dialog.classList.contains('sheet')) dialog.addEventListener('click', (event) => { if (event.target === dialog && !state.pending) dialog.close(); });
}
for (const id of ['expense-new', 'nav-new', 'empty-add']) $(id).addEventListener('click', () => openExpense());

$('filters').addEventListener('submit', (event) => { event.preventDefault(); apply({ keepGranularity: true }); });
let searchTimer;
$('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => apply({ keepGranularity: true }), 300); });
for (const id of ['filter-group', 'filter-category', 'filter-account', 'filter-tag', 'filter-not-tag', 'filter-vehicle', 'filter-kind']) $(id).addEventListener('change', () => apply({ keepGranularity: true }));
for (const id of ['filter-from', 'filter-to']) $(id).addEventListener('change', () => { const f = $('filter-from').value, t = $('filter-to').value; if (validISO(f) && validISO(t) && f <= t) apply(); });
$('filter-reset').addEventListener('click', () => { $('filters').reset(); setDates(...presets['this-month']()); apply(); });
$('filters-toggle').addEventListener('click', () => {
  const panel = $('filter-panel'); panel.hidden = !panel.hidden;
  $('filters-toggle').setAttribute('aria-expanded', String(!panel.hidden));
});
$('period-prev').addEventListener('click', () => setPeriod(...shiftRange(state.filters.get('from'), state.filters.get('to'), -1)));
$('period-next').addEventListener('click', () => setPeriod(...shiftRange(state.filters.get('from'), state.filters.get('to'), 1)));
$('period-preset').addEventListener('change', () => {
  const value = $('period-preset').value;
  if (value === 'custom') {
    $('period-preset').value = matchPreset(state.filters.get('from'), state.filters.get('to'));
    $('filter-panel').hidden = false; $('filters-toggle').setAttribute('aria-expanded', 'true');
    $('filter-from').focus(); try { $('filter-from').showPicker?.(); } catch { /* not allowed */ }
    return;
  }
  if (presets[value]) setPeriod(...presets[value]());
});
$('sort').addEventListener('change', () => { state.sort = $('sort').value; state.page = 1; refresh(); });
$('page-size').addEventListener('change', () => { state.limit = Number($('page-size').value); state.page = 1; refresh(); });
$('previous').addEventListener('click', () => { if (state.page > 1 && !state.loading) { state.page--; refresh(); window.scrollTo({ top: 0 }); } });
$('next').addEventListener('click', () => { if (!state.loading) { state.page++; refresh(); window.scrollTo({ top: 0 }); } });
for (const g of ['daily', 'monthly', 'yearly']) $(`chart-${g}`).addEventListener('click', () => { state.granularity = g; if (state.analytics) renderTrend(); });
for (const b of document.querySelectorAll('[data-series]')) b.addEventListener('click', () => { state.series = b.dataset.series; store.set('exppenses.series', state.series); if (state.analytics) renderTrend(); });
for (const b of document.querySelectorAll('[data-catkind]')) b.addEventListener('click', () => { state.catKind = b.dataset.catkind; state.catGroup = null; if (state.analytics) renderCategories(); });
$('trend-hint-button').addEventListener('click', () => { setPeriod(...presets['last-5y']()); state.granularity = 'yearly'; });

for (const link of document.querySelectorAll('a[href="#moviments"], a[href="#resum"]')) link.addEventListener('click', (event) => { event.preventDefault(); setView(link.getAttribute('href') === '#moviments' ? 'ledger' : 'overview'); });
window.addEventListener('hashchange', () => setView(viewFromHash()));
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target;
  if (target.closest('input, select, textarea, [contenteditable], dialog')) return;
  if (event.key === 'n' || event.key === 'N') { event.preventDefault(); openExpense(); }
  else if (event.key === 'ArrowLeft' && state.filters.get('from')) $('period-prev').click();
  else if (event.key === 'ArrowRight' && state.filters.get('from')) $('period-next').click();
});
let lastWidth = 0, lastHeight = 0;
new ResizeObserver((entries) => {
  const w = Math.round(entries[0].contentRect.width);
  const h = Math.round(entries[0].contentRect.height);
  if (w !== lastWidth || h !== lastHeight) { lastWidth = w; lastHeight = h; if (state.analytics && state.view === 'overview') renderTrend(); }
}).observe($('trend-chart'));

$('export').addEventListener('click', async () => {
  $('export').disabled = true;
  try {
    const response = await fetch(`/api/export.csv?${query()}`, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || 'No s’ha pogut exportar.'); }
    const url = URL.createObjectURL(await response.blob());
    const link = node('a'); link.href = url; link.download = `despeses-${state.filters.get('from')}_${state.filters.get('to')}.csv`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast('CSV descarregat');
  } catch (error) { notice(error.message); }
  finally { $('export').disabled = !state.analytics; }
});

/* ================================================================
   Start
   ================================================================ */
async function init() {
  try {
    notice('');
    const [me, taxonomy] = await Promise.all([api('/api/me'), api('/api/taxonomy')]);
    state.me = me; state.taxonomy = visibleTaxonomy(taxonomy); setupFormats();
    $('user-name').textContent = me.name;
    $('member-names').textContent = me.members.length > 1 ? `Llibre de ${me.members.map((m) => m.name).join(' i ')}` : 'Llibre personal';
    $('avatar').textContent = [...me.name].slice(0, 2).join('').toLocaleUpperCase('ca');
    $('currency-label').textContent = currencySymbol();
    if (['expense', 'income', 'both'].includes(store.get('exppenses.series'))) state.series = store.get('exppenses.series');
    let saved = null;
    try { saved = JSON.parse(store.get('exppenses.compare') || 'null'); } catch { saved = null; }
    state.comparison = Array.isArray(saved) ? saved.filter((id) => state.taxonomy.categories.some((c) => c.id === id)).slice(0, 20)
      : state.taxonomy.categories.filter((c) => ['Gas', 'Llum', 'Aigua'].includes(c.name)).map((c) => c.id);
    renderTaxonomyFilters();
    for (const id of ['expense-new', 'nav-new']) $(id).disabled = false;
    await refresh();
    maybePromptOdometer();
  } catch (error) {
    $('user-name').textContent = 'Sense connexió';
    $('results-label').textContent = 'No s’ha pogut carregar l’espai.';
    setBusy(false); notice(error.message, true);
  }
}
// Mobile keyboards resize the visual viewport, not always the layout viewport.
function syncViewport() {
  const viewport = window.visualViewport;
  document.documentElement.style.setProperty('--viewport-height', `${viewport?.height ?? window.innerHeight}px`);
  document.documentElement.style.setProperty('--viewport-top', `${viewport?.offsetTop ?? 0}px`);
}
window.visualViewport?.addEventListener('resize', syncViewport);
window.visualViewport?.addEventListener('resize', () => {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active?.matches('input, textarea, select') && active.closest('dialog[open] .sheet-body')) {
      active.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
  });
});
window.visualViewport?.addEventListener('scroll', syncViewport);
window.addEventListener('resize', syncViewport);
syncViewport();
setDates(...presets['this-month']());
captureFilters(); syncFilterUI(); setView(viewFromHash(), { scroll: false });
init();
