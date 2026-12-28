'use strict';
// Интерфейс трекера. Только чтение: прогресс меняет преподаватель через GitHub.
const M = window.AcademyModel;
const { STATUS, PRIMARY, SECURE, normalize, tokens } = M;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const DIM = { K: 'Знание', U: 'Понимание', P: 'Практика', E: 'Слух', T: 'Творчество' };
const GRADE = ['0 · Не выполнено', '1 · С подсказкой', '2 · Самостоятельно', '3 · Перенос'];
const CATEGORY = { Core: 'Основная', Advanced: 'Продвинутая', Elective: 'Дополнительная' };
const TYPE = { review: 'Проверка', session: 'Сессия', gap: 'Пробел', project: 'Проект', integration: 'Интеграция', assessment: 'Аттестация' };
const PAGES = {
  home: ['Обзор', '◫'], topics: ['Темы', '☰'], reviews: ['Повторения', '↺'], journal: ['Журнал', '✎'],
  route: ['Маршрут', '⇢'], finish: ['Выпуск', '⚑'], data: ['Данные', '⚙']
};

let curriculum, progressData, model;
let page = 'home', state = {}, handledHash = null, visibleTopics = [], openFacet = null, filtersOpen = false;
const lastHash = {}, scrolls = {}, collapsed = new Set();

// ---------- Форматы ----------
const plural = (n, one, few, many) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many}`;
const topicsN = n => plural(n, 'тема', 'темы', 'тем');
function day(s, weekday = false) {
  if (isNaN(Date.parse(s))) return s;
  const options = { day: 'numeric', month: 'short', timeZone: 'UTC' };
  if (weekday) options.weekday = 'short';
  if (s.slice(0, 4) !== model.today.slice(0, 4)) options.year = 'numeric';
  return new Intl.DateTimeFormat('ru-RU', options).format(new Date(s + 'T00:00:00Z'));
}
function dueText(s) {
  const n = M.daysBetween(model.today, s);
  if (n === 0) return 'Сегодня';
  if (n === 1) return 'Завтра';
  return n < 0 ? `Просрочено на ${-n} дн.` : `Через ${n} дн.`;
}
function highlight(text, words = []) {
  text = String(text ?? '');
  const low = normalize(text);
  if (!words.length || low.length !== text.length) return esc(text);
  const hit = new Uint8Array(text.length);
  for (const w of words) for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + 1)) hit.fill(1, i, i + w.length);
  let out = '';
  for (let i = 0; i < text.length;) {
    let j = i;
    while (j < text.length && hit[j] === hit[i]) j++;
    out += hit[i] ? `<mark>${esc(text.slice(i, j))}</mark>` : esc(text.slice(i, j));
    i = j;
  }
  return out;
}
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, 2600);
}

// ---------- Адрес: раздел и все фильтры хранятся в hash ----------
function hashFor(name, params = {}) {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    const value = Array.isArray(v) ? v.join(',') : v;
    if (value) query.set(k, value);
  }
  const text = query.toString().replace(/%2C/g, ',');
  return '#/' + name + (text ? '?' + text : '');
}
const link = (name, params) => esc(hashFor(name, params));

const PREFS_KEY = 'beatmaking-academy-ui';
let prefs = {};
try { prefs = JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch {}
function savePrefs(name, values) {
  prefs[name] = { ...prefs[name], ...values };
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch {}
}

const sortDir = (list, key) => list.sorts[key].dir || 'asc';
function parseHash(hash) {
  const [path, query = ''] = hash.replace(/^#\/?/, '').split('?');
  const name = Object.hasOwn(PAGES, path) ? path : 'home';
  const params = Object.fromEntries(new URLSearchParams(query));
  const list = LISTS[name];
  if (list) {
    for (const f of list.facets()) params[f.key] = params[f.key] ? params[f.key].split(',') : [];
    const saved = prefs[name] || {};
    const levels = v => [...new Set([v ?? []].flat().join(',').split(','))].filter(k => Object.hasOwn(list.sorts, k));
    const dirs = (params.dir || '').split(',');
    params.sort = [params.sort, saved.sort, list.defaults.sort].map(levels).find(x => x.length);
    params.dir = params.sort.map((k, i) => ['asc', 'desc'].includes(dirs[i]) ? dirs[i] : sortDir(list, k));
    if (!Object.hasOwn(list.groups, params.group)) params.group = Object.hasOwn(list.groups, saved.group) ? saved.group : list.defaults.group;
    if (list.views && !Object.hasOwn(list.views, params.view)) params.view = saved.view || list.defaults.view;
    if (list.scopes && !Object.hasOwn(list.scopes, params.scope)) params.scope = list.defaults.scope;
  }
  return { name, params };
}
function currentHash(extra = {}) {
  const params = { ...state, ...extra }, list = LISTS[page];
  if (list) {
    if (params.sort.every((k, i) => params.dir[i] === sortDir(list, k))) delete params.dir;
    params.sort = params.sort.join(',');
    for (const [k, v] of Object.entries(list.defaults)) if (params[k] === v && !(prefs[page]?.[k] && String(prefs[page][k]) !== v)) delete params[k];
  }
  return hashFor(page, params);
}
// Safari ограничивает частоту replaceState. При отказе фильтр всё равно сработает.
function replaceHash(hash, historyState = history.state) {
  try { history.replaceState(historyState, '', hash); } catch {}
  handledHash = location.hash;
}
// Фильтры меняют текущую запись истории. Кнопка «Назад» возвращает на предыдущий раздел.
function setState(patch) {
  Object.assign(state, patch);
  replaceHash(currentHash());
  remember();
  if (LISTS[page]) updateList(); else renderPage();
}
const remember = () => { lastHash[page] = currentHash({ topic: '' }); };

function route(fromLink = false) {
  if (!model) return;
  if (location.hash === handledHash) return;
  const before = handledHash === null ? null : currentHash({ topic: '' });
  if (before) scrolls[before] = scrollY;
  handledHash = location.hash;
  const { name, params } = parseHash(location.hash);
  page = name;
  state = params;
  remember();
  if (lastHash[page] !== before) {
    openFacet = null;
    renderPage();
    scrollTo(0, fromLink ? 0 : scrolls[lastHash[page]] || 0);
    if (before) $('#heading').focus({ preventScroll: true });
  }
  if ($('#palette').open) $('#palette').close();
  syncDrawer();
}
let linkClicked = false;
for (const type of ['popstate', 'hashchange']) addEventListener(type, () => { route(linkClicked); linkClicked = false; });

// ---------- Общие элементы ----------
const pill = (text, cls = '') => `<span class="pill ${cls}">${esc(text)}</span>`;
const statusPill = u => `<span class="pill status"><i class="dot s${u.status}"></i>${STATUS[u.status]}</span>`;
const empty = text => `<p class="empty">${text}</p>`;
const topicLink = (u, html, cls = '') => `<a class="${cls}" href="${link('topics', { topic: u.id })}" data-topic="${esc(u.id)}">${html}</a>`;
const topicChip = id => {
  const u = model.byId.get(id);
  return u ? topicLink(u, `<i class="dot s${u.status}"></i>${esc(id)}<span>${esc(u.title)}</span>`, 'chip') : '';
};
function bar(p) {
  const w = n => (p.total ? 100 * n / p.total : 0).toFixed(2);
  return `<div class="bar" role="img" aria-label="Первично ${p.primary} из ${p.total}, устойчиво ${p.secure}"><span class="primary" style="width:${w(p.primary)}%"></span><span class="secure" style="width:${w(p.secure)}%"></span></div>`;
}
const critClass = c => c.grade === null ? 'none' : c.grade < 2 ? 'bad' : c.streak >= 3 ? 'strong' : 'ok';
const critTitle = c => c.grade === null ? `${DIM[c.dim]} — ещё не проверено` : `${DIM[c.dim]} — оценка ${c.grade}, серия ${c.streak} из 3, повторить ${day(c.due)}`;
const dims = u => `<span class="dims">${u.criteria.map(c => `<i class="dim ${critClass(c)}" role="img" title="${esc(critTitle(c))}" aria-label="${esc(critTitle(c))}">${c.dim}</i>`).join('')}</span>`;
const duePill = s => s ? pill(dueText(s), s < model.today ? 'late' : s === model.today ? 'due' : '') : '';

// ---------- Списки: темы, повторения, журнал ----------
const subjectFacet = get => ({ key: 'subject', label: 'Направление', get, options: () => Object.entries(model.C.subjects) });
const trackFacet = get => ({ key: 'track', label: 'Часть программы', get, options: () => [['artist', 'Исполнитель'], ['producer', 'Продакшен']] });
const track = u => u.artist ? 'artist' : 'producer';
const unitText = u => `${u.id} ${u.id.replace('-', '')} ${u.title} ${u.subjectName} ${CATEGORY[u.category]}`;
const dueBucket = s => !s ? 'none' : s < model.today ? 'late' : s === model.today ? 'today' : s <= M.addDays(model.today, 7) ? 'week' : 'later';
const DUE = [['late', 'Просрочено'], ['today', 'Сегодня'], ['week', 'В ближайшие 7 дней'], ['later', 'Позже'], ['none', 'Не назначено']];
const dueGroup = s => { const k = dueBucket(s), i = DUE.findIndex(x => x[0] === k); return { key: k, label: DUE[i][1], rank: i }; };
const subjectGroup = u => ({ key: u.subject, label: u.subjectName, rank: Object.keys(model.C.subjects).indexOf(u.subject) });
const subjectRank = u => u ? Object.keys(model.C.subjects).indexOf(u.subject) : null;
const moduleFacet = get => ({ key: 'module', label: 'Модуль', get, options: () => model.C.modules.map(m => [m.id, `${m.id}. ${m.title}`]) });
const NO_GROUP = { label: 'Без групп' };

const LISTS = {
  topics: {
    placeholder: 'Название, код или критерий…',
    items: () => model.units,
    text: u => unitText(u) + ' ' + u.criteria.map(c => c.text).join(' '),
    count: topicsN,
    defaults: { sort: 'order', group: 'module', view: 'list' },
    views: { list: ['☰', 'Списком'], cards: ['▦', 'Карточками с критериями'] },
    facets: () => [
      subjectFacet(u => u.subject),
      moduleFacet(u => u.module),
      { key: 'status', label: 'Статус', get: u => u.status, options: () => STATUS.map((s, i) => [i, s]) },
      { key: 'access', label: 'Доступ', get: u => u.unlocked ? 'open' : 'locked', options: () => [['open', 'Открыта'], ['locked', 'Ждёт предпосылок']] },
      { key: 'due', label: 'Повторение', get: u => dueBucket(u.due), options: () => DUE },
      { key: 'dim', label: 'Критерий', get: u => u.criteria.map(c => c.dim), options: () => Object.entries(DIM) },
      trackFacet(track),
      { key: 'category', label: 'Тип темы', get: u => u.category, options: () => Object.entries(CATEGORY) },
      { key: 'gap', label: 'Пробелы', get: u => u.critical ? ['open', 'critical'] : u.gaps.length ? 'open' : 'none', options: () => [['critical', 'Критический'], ['open', 'Любой открытый'], ['none', 'Нет открытых']] }
    ],
    presets: [
      ['Все', {}], ['Можно начать', { access: ['open'], status: ['0'] }], ['В работе', { status: ['1', '2'] }],
      ['Пора повторить', { due: ['late', 'today'] }], ['Есть пробел', { gap: ['open'] }], ['Проекты', { subject: ['PJ', 'RP'] }]
    ],
    sorts: {
      order: { label: 'По программе', get: u => u.order, unique: true },
      subject: { label: 'По направлению', get: subjectRank },
      module: { label: 'По модулю', get: u => u.module },
      title: { label: 'По названию', get: u => u.title, unique: true },
      id: { label: 'По коду', get: u => u.id, unique: true },
      status: { label: 'По статусу', get: u => u.status, dir: 'desc' },
      due: { label: 'По дате повторения', get: u => u.due },
      last: { label: 'По последней проверке', get: u => u.last, dir: 'desc' },
      weakest: { label: 'По слабой оценке', get: u => u.weakest },
      blocks: { label: 'По числу ждущих тем', get: u => u.blocks, dir: 'desc' }
    },
    groups: {
      module: { label: 'По модулям', get: u => ({ key: u.module, label: `Модуль ${u.module}. ${model.C.modules.find(m => m.id === u.module)?.title || ''}` }) },
      subject: { label: 'По направлениям', get: subjectGroup },
      status: { label: 'По статусу', get: u => ({ key: u.status, label: STATUS[u.status], rank: -u.status }) },
      due: { label: 'По сроку повторения', get: u => dueGroup(u.due) },
      access: { label: 'По доступу', get: u => u.unlocked ? { key: 'open', label: 'Открытые темы', rank: 0 } : { key: 'locked', label: 'Ждут предпосылок', rank: 1 } },
      none: NO_GROUP
    },
    groupNote: items => { const p = M.progress(items); return `освоено ${p.primary} из ${p.total}`; },
    unit: u => u,
    row: topicRow,
    empty: 'По этим условиям тем нет. Убери один из фильтров или сбрось все.'
  },
  reviews: {
    placeholder: 'Тема, код или задание…',
    items: () => model.checks.filter(c => c.due || c.unit.started),
    text: c => `${unitText(c.unit)} ${DIM[c.dim]} ${c.text}`,
    count: n => plural(n, 'проверка', 'проверки', 'проверок'),
    defaults: { sort: 'order', group: 'none', scope: 'due' },
    scopes: {
      due: ['Пора повторить', c => c.due && c.due <= model.today],
      soon: ['Впереди', c => c.due > model.today],
      new: ['Ещё не проверено', c => !c.due],
      all: ['Все', () => true]
    },
    facets: () => [
      subjectFacet(c => c.unit.subject),
      moduleFacet(c => c.unit.module),
      { key: 'due', label: 'Срок', get: c => dueBucket(c.due), options: () => DUE },
      { key: 'dim', label: 'Критерий', get: c => c.dim, options: () => Object.entries(DIM) },
      { key: 'grade', label: 'Последняя оценка', get: c => c.grade ?? 'none', options: () => [...GRADE.map((g, i) => [i, g]), ['none', 'Нет оценки']] },
      { key: 'streak', label: 'Серия', get: c => Math.min(3, c.streak), options: () => [[0, '0 из 3'], [1, '1 из 3'], [2, '2 из 3'], [3, 'Закреплено']] },
      { key: 'priority', label: 'Важность', get: c => c.unit.priority, options: () => [[0, 'Критический пробел'], [1, 'Обязательная тема'], [2, 'Дополнительная']] },
      trackFacet(c => track(c.unit)),
      { key: 'day', label: 'День', hidden: true, get: c => c.due, options: () => state.day.map(d => [d, day(d)]) }
    ],
    sorts: {
      order: { label: 'По приоритету', get: c => c.order, unique: true },
      subject: { label: 'По направлению', get: c => subjectRank(c.unit) },
      module: { label: 'По модулю', get: c => c.unit.module },
      due: { label: 'По сроку', get: c => c.due },
      grade: { label: 'По оценке', get: c => c.grade },
      streak: { label: 'По серии', get: c => c.streak },
      last: { label: 'По последней проверке', get: c => c.last, dir: 'desc' },
      id: { label: 'По коду темы', get: c => c.unit.id }
    },
    groups: {
      none: NO_GROUP,
      topic: { label: 'По темам', get: c => ({ key: c.unit.id, label: `${c.unit.id} · ${c.unit.title}`, rank: c.unit.order }) },
      due: { label: 'По дням', get: c => c.due ? { key: c.due, label: `${day(c.due, true)} · ${dueText(c.due).toLowerCase()}`, rank: c.due } : { key: 'none', label: 'Не назначено', rank: '9' } },
      dim: { label: 'По критериям', get: c => ({ key: c.dim, label: DIM[c.dim], rank: 'KUPET'.indexOf(c.dim) }) },
      subject: { label: 'По направлениям', get: c => subjectGroup(c.unit) }
    },
    before: forecast,
    copy: true,
    unit: c => c.unit,
    row: reviewRow,
    empty: 'Здесь ничего нет. Посмотри вкладку «Впереди» или сбрось фильтры.'
  },
  journal: {
    placeholder: 'Поиск по заметкам, темам, датам…',
    items: () => model.journal,
    text: r => `${TYPE[r.type]} ${r.date} ${r.unit ? unitText(r.unit) : ''} ${r.dim ? DIM[r.dim] : ''} ${r.title || ''} ${r.note}`,
    count: n => plural(n, 'запись', 'записи', 'записей'),
    defaults: { sort: 'date', group: 'day' },
    dates: true,
    facets: () => [
      { key: 'type', label: 'Тип записи', get: r => r.type, options: () => Object.entries(TYPE) },
      { key: 'grade', label: 'Оценка', get: r => r.grade ?? 'none', options: () => GRADE.map((g, i) => [i, g]) },
      { key: 'dim', label: 'Критерий', get: r => r.dim ?? 'none', options: () => Object.entries(DIM) },
      subjectFacet(r => r.unit?.subject ?? 'none'),
      moduleFacet(r => r.unit?.module ?? 'none'),
      { key: 'state', label: 'Состояние', get: r => r.state ?? 'none', options: () => [['open', 'Открыто / не зачтено'], ['closed', 'Закрыто / зачтено']] },
      { key: 'unit', label: 'Тема', hidden: true, get: r => r.unit?.id ?? 'none', options: () => state.unit.map(id => [id, id]) }
    ],
    presets: [['Всё', {}], ['Проверки', { type: ['review'] }], ['Сессии', { type: ['session'] }], ['Ошибки', { grade: ['0', '1'] }], ['Открытые пробелы', { type: ['gap'], state: ['open'] }], ['Проекты', { type: ['project'] }]],
    sorts: {
      date: { label: 'По дате', get: r => r.date, dir: 'desc' },
      subject: { label: 'По направлению', get: r => subjectRank(r.unit) },
      module: { label: 'По модулю', get: r => r.unit?.module },
      grade: { label: 'По оценке', get: r => r.grade },
      id: { label: 'По коду темы', get: r => r.unit?.id },
      minutes: { label: 'По длительности', get: r => r.minutes, dir: 'desc' }
    },
    groups: {
      day: { label: 'По дням', get: r => ({ key: r.date, label: day(r.date, true), rank: -Date.parse(r.date) }), sort: 'date' },
      topic: { label: 'По темам', get: r => r.unit ? { key: r.unit.id, label: `${r.unit.id} · ${r.unit.title}`, rank: r.unit.order } : { key: 'none', label: 'Без темы', rank: 1e6 } },
      type: { label: 'По типу', get: r => ({ key: r.type, label: TYPE[r.type], rank: Object.keys(TYPE).indexOf(r.type) }) },
      dim: { label: 'По критериям', get: r => r.dim ? { key: r.dim, label: DIM[r.dim], rank: 'KUPET'.indexOf(r.dim) } : { key: 'none', label: 'Без критерия', rank: 9 } },
      none: NO_GROUP
    },
    before: () => `<p class="muted">${plural(new Set(model.P.sessions.map(s => s.date)).size, 'день', 'дня', 'дней')} с сессиями · ${hours()} активной работы</p>`,
    unit: r => r.unit,
    row: journalRow,
    empty: 'Записей нет. Измени период или сбрось фильтры.'
  }
};

function topicRow(u, words) {
  const titleText = normalize(unitText(u));
  const extra = words.filter(w => !titleText.includes(w));
  const found = extra.length ? u.criteria.filter(c => extra.some(w => normalize(c.text).includes(w))) : [];
  const cards = state.view === 'cards';
  const shown = cards ? u.criteria : found;
  return topicLink(u, `
    <span class="code">${highlight(u.id, words)}</span>
    <span class="row-main"><b>${highlight(u.title, words)}</b>
      <small>${highlight(u.subjectName, words)}${u.required ? '' : ' · дополнительная'}${u.critical ? ' · <em class="amber">критический пробел</em>' : ''}</small>
      ${u.unlocked ? '' : `<small>Сначала ${esc(u.missing.join(', '))}</small>`}
      ${shown.map(c => `<small class="crit">${DIM[c.dim]}. ${highlight(c.text, words)}</small>`).join('')}</span>
    <span class="row-side">${dims(u)}${statusPill(u)}${duePill(u.due)}${state.sort.includes('blocks') && u.blocks ? pill('Ждут ' + topicsN(u.blocks)) : ''}</span>`, u.unlocked ? 'row' : 'row locked');
}
function reviewRow(c, words) {
  return topicLink(c.unit, `
    <span class="code">${highlight(c.unit.id, words)}</span>
    <span class="row-main"><b>${highlight(DIM[c.dim], words)} · ${highlight(c.unit.title, words)}</b>
      <small class="crit">${highlight(c.text, words)}</small>
      ${c.unit.critical ? '<small class="amber">Критический пробел в теме</small>' : ''}</span>
    <span class="row-side">${c.grade === null ? pill('Нет оценки') : `${pill('Оценка ' + c.grade, c.grade < 2 ? 'due' : '')}${pill(`Серия ${Math.min(3, c.streak)} из 3`)}`}${duePill(c.due)}</span>`, 'row');
}
function note(text, words) {
  if (text.length < 240) return `<p>${highlight(text, words)}</p>`;
  const head = text.slice(0, 200).replace(/\s+\S*$/, '');
  return `<details class="long" ${words.length ? 'open' : ''}><summary><span class="short">${esc(head)}… </span><span class="more">Показать полностью</span><span class="less">Свернуть</span></summary><p>${highlight(text, words)}</p></details>`;
}
function journalRow(r, words) {
  const states = { gap: ['Открыт', 'Закрыт'], project: ['В работе', 'Завершён'], assessment: ['Нет зачёта', 'Зачтена'] }[r.type];
  const title = r.unit ? `${highlight(r.unit.id, words)} · ${highlight(r.unit.title, words)}` : highlight(r.title || (r.minutes ? duration(r.minutes) : ''), words);
  return `<article class="row entry">
    <span class="code">${esc(day(r.date))}</span>
    <div class="row-main"><small>${highlight(TYPE[r.type], words)}${r.dim ? ' · ' + highlight(DIM[r.dim], words) : ''}${r.critical ? ' · критический' : ''}</small>
      <b>${r.unit ? topicLink(r.unit, title) : title}</b>${r.note ? note(r.note, words) : ''}</div>
    <span class="row-side">${r.grade === undefined ? '' : pill('Оценка ' + r.grade, r.grade < 2 ? 'due' : '')}${states ? pill(states[+(r.state === 'closed')], r.state === 'open' ? 'due' : '') : ''}</span></article>`;
}
const duration = m => m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч${m % 60 ? ` ${m % 60} мин` : ''}`;
const hours = () => duration(model.P.sessions.reduce((n, s) => n + s.minutes, 0));

function forecast() {
  const days = Array.from({ length: 14 }, (_, i) => M.addDays(model.today, i));
  const late = model.checks.filter(c => c.due && c.due < model.today).length;
  const cols = [
    ['Раньше', 'Долг', late, link('reviews', { due: ['late'] }), 'Просрочено', 'late'],
    ...days.map((d, i) => [i ? day(d).split(' ')[0] : 'Сегодня', day(d).split(' ')[0], model.checks.filter(c => c.due === d).length, link('reviews', { scope: 'all', day: d }), day(d, true), i ? '' : 'today', d])
  ];
  const max = Math.max(1, ...cols.map(c => c[2]));
  return `<section class="card forecast"><h2>Нагрузка на две недели</h2><p class="muted">Сколько проверок уже назначено на каждый день. Нажми на столбец, чтобы увидеть их.</p>
    <div class="bars">${cols.map(([label, short, n, href, title, cls, d]) => `<a class="${cls} ${d && state.day?.includes(d) ? 'active' : ''}" href="${href}" title="${esc(title)} — ${n}" aria-label="${esc(title)} — ${plural(n, 'проверка', 'проверки', 'проверок')}"><span class="n">${n || ''}</span><span class="col" style="height:${Math.round(76 * n / max)}px"></span><span class="x"><span class="wide">${label}</span><span class="tight">${short}</span></span></a>`).join('')}</div></section>`;
}

function selectList(list) {
  const facets = list.facets(), words = tokens(state.q);
  let base = list.items();
  if (words.length) base = base.filter(x => M.matches(normalize(list.text(x)), words));
  if (list.dates) base = base.filter(x => (!state.from || x.date >= state.from) && (!state.to || x.date <= state.to));
  const scoped = list.scopes ? base.filter(list.scopes[state.scope][1]) : base;
  const items = M.sortLevels(M.applyFacets(scoped, facets, state), state.sort.map((k, i) => ({ get: list.sorts[k].get, dir: state.dir[i] })));
  return { facets, words, base, scoped, items };
}

function listPage(list) {
  const options = (map, value) => Object.entries(map).map(([k, v]) => `<option value="${k}" ${k === value ? 'selected' : ''}>${v.label}</option>`).join('');
  return `<div id="before">${list.before ? list.before() : ''}</div>
    <div id="tabs" class="tabs"></div>
    <div class="toolbar">
      <input id="search" type="search" placeholder="${list.placeholder}" aria-label="Поиск в разделе" value="${esc(state.q)}" autocomplete="off">
      <button id="toggleFilters" class="narrow" aria-expanded="${filtersOpen}" aria-controls="facets"></button>
      <label class="select"><span>Группы</span><select id="group">${options(list.groups, state.group)}</select></label>
      ${list.views ? `<div class="segmented" role="group" aria-label="Вид">${Object.entries(list.views).map(([k, v]) => `<button id="view-${k}" data-view="${k}" title="${v[1]}" aria-label="${v[1]}">${v[0]}</button>`).join('')}</div>` : ''}
    </div>
    <div id="sorts" class="sorts" role="group" aria-label="Сортировка"></div>
    <div id="facets" class="facets"></div>
    ${list.dates ? `<div class="dates"><label>С <input type="date" id="from" max="${model.today}" value="${esc(state.from)}"></label><label>По <input type="date" id="to" max="${model.today}" value="${esc(state.to)}"></label>
      <button data-period="7">7 дней</button><button data-period="30">30 дней</button><button data-period="">Всё время</button></div>` : ''}
    <div id="chips" class="chips"></div>
    <div id="summary" class="summary"></div>
    <div id="results"></div>`;
}
// Уровни сортировки: каждый следующий упорядочивает темы, равные по предыдущим.
function sortControls(list) {
  const option = (k, on) => `<option value="${k}" ${on ? 'selected' : ''}>${list.sorts[k].label}</option>`;
  const free = Object.keys(list.sorts).filter(k => !state.sort.includes(k));
  return state.sort.map((key, i) => {
    const desc = state.dir[i] === 'desc', title = desc ? 'По убыванию' : 'По возрастанию', n = i ? ` ${i + 1}` : '';
    return `<span class="sort-level"><label class="select"><span>${i ? 'затем' : 'Порядок'}</span><select id="sort-${i}" data-sort="${i}" aria-label="Сортировка${n}">${Object.keys(list.sorts).filter(k => k === key || free.includes(k)).map(k => option(k, k === key)).join('')}</select></label><button id="direction-${i}" data-direction="${i}" title="${title}" aria-label="Направление сортировки${n}: ${title.toLowerCase()}">${desc ? '↓' : '↑'}</button>${state.sort.length > 1 ? `<button id="unsort-${i}" data-unsort="${i}" title="Убрать" aria-label="Убрать сортировку «${list.sorts[key].label}»">×</button>` : ''}</span>`;
  }).join('') + (free.length ? `<select id="addSort" class="add-sort" aria-label="Добавить уровень сортировки"><option value="">+ Ещё сортировка</option>${free.map(k => option(k)).join('')}</select>` : '');
}
function setSort(levels) {
  // После уникального признака равных тем нет, следующие уровни ничего не меняют.
  const unique = levels.findIndex(([k]) => LISTS[page].sorts[k].unique);
  if (unique >= 0) levels = levels.slice(0, unique + 1);
  const sort = levels.map(l => l[0]);
  savePrefs(page, { sort });
  setState({ sort, dir: levels.map(l => l[1]) });
}
const sortState = () => state.sort.map((k, i) => [k, state.dir[i]]);

// Быстрая выборка заменяет только другую быструю выборку. Остальные фильтры остаются.
const presetActive = preset => Object.keys(preset).length > 0 && Object.entries(preset).every(([k, v]) => sameSet(state[k], v));
function presetState(list, preset) {
  if (!Object.keys(preset).length) return clearFilters();
  const next = {};
  for (const [, other] of list.presets) if (presetActive(other)) for (const k of Object.keys(other)) next[k] = [];
  return presetActive(preset) ? next : { ...next, ...structuredClone(preset) };
}
const sameSet = (a = [], b = []) => a.length === b.length && a.every(x => b.includes(x));

// Обновляет всё, кроме поля поиска: так не сбивается ввод на телефоне.
function updateList() {
  const list = LISTS[page], { facets, words, base, scoped, items } = selectList(list);
  const activeId = document.activeElement?.id;
  const panelScroll = $('.facet[open] .options')?.scrollTop || 0;
  const counts = M.facetCounts(scoped, facets, state);
  const selected = facets.flatMap(f => state[f.key].map(v => [f, v]));

  $('#before').innerHTML = list.before ? list.before() : '';
  $('#tabs').innerHTML = list.scopes
    ? Object.entries(list.scopes).map(([k, [label, test]]) => `<button id="scope-${k}" data-scope="${k}" aria-pressed="${state.scope === k}">${label}<i>${M.applyFacets(base.filter(test), facets, state).length}</i></button>`).join('')
    : list.presets.map(([label, preset], i) => `<button id="preset-${i}" data-preset="${i}" aria-pressed="${Object.keys(preset).length ? presetActive(preset) : !selected.length}">${label}<i>${M.applyFacets(base, facets, presetActive(preset) ? state : { ...state, ...presetState(list, preset) }).length}</i></button>`).join('');

  $('#facets').classList.toggle('open', filtersOpen);
  $('#toggleFilters').textContent = 'Фильтры' + (selected.length ? ' · ' + selected.length : '');
  $('#toggleFilters').setAttribute('aria-expanded', filtersOpen);
  $('#facets').innerHTML = facets.filter(f => !f.hidden).map(f => `
    <details class="facet" data-facet="${f.key}" ${openFacet === f.key ? 'open' : ''}>
      <summary id="facet-${f.key}" class="${state[f.key].length ? 'active' : ''}">${f.label}${state[f.key].length ? `<i>${state[f.key].length}</i>` : ''}</summary>
      <div class="options">${f.options().map(([v, label]) => {
        const n = counts[f.key][v] || 0, on = state[f.key].includes(String(v));
        return `<label class="${n || on ? '' : 'zero'}"><input type="checkbox" id="f-${f.key}-${v}" data-key="${f.key}" value="${v}" ${on ? 'checked' : ''}><span>${esc(label)}</span><i>${n}</i></label>`;
      }).join('')}</div></details>`).join('');
  if ($('.facet[open] .options')) $('.facet[open] .options').scrollTop = panelScroll;

  const filtered = selected.length || state.q || state.from || state.to;
  $('#chips').innerHTML = selected.map(([f, v]) => `<button class="chip" data-remove="${f.key}" data-value="${esc(v)}" aria-label="Убрать фильтр ${esc(f.label)}">${esc(f.label)}: ${esc(f.options().find(o => String(o[0]) === v)?.[1] ?? v)} <b aria-hidden="true">×</b></button>`).join('')
    + (filtered ? '<button id="reset" class="link">Сбросить всё</button>' : '');

  $('#sorts').innerHTML = sortControls(list);
  document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === state.view));
  document.querySelectorAll('[data-period]').forEach(b => b.setAttribute('aria-pressed', !state.to && (state.from || '') === periodStart(b.dataset.period)));

  const grouped = state.group !== 'none';
  $('#summary').innerHTML = `<span role="status">${items.length === list.items().length ? list.count(items.length) : `${list.count(items.length)} из ${list.items().length}`}</span>
    ${grouped && items.length ? '<button id="collapseAll" class="link">Свернуть группы</button><button id="expandAll" class="link">Развернуть</button>' : ''}
    ${list.copy && items.length ? '<button id="copyList" class="link">Копировать список</button>' : ''}`;

  const rows = xs => `<div class="rows ${state.view === 'cards' ? 'cards' : ''}">${xs.map(x => list.row(x, words)).join('')}</div>`;
  // Если список отсортирован по тому же признаку, что и группы, группы идут в том же порядке.
  const groupSort = list.groups[state.group].sort || state.group, level = state.sort.indexOf(groupSort);
  let groups = grouped ? M.groupItems(items, list.groups[state.group].get) : [];
  if (level >= 0) groups = M.sortItems(groups.map((g, order) => ({ ...g, order })), g => list.sorts[groupSort].get(g.items[0]), state.dir[level]);
  $('#results').innerHTML = !items.length ? `<div class="card">${empty(list.empty)}</div>`
    : !grouped ? rows(items)
    : groups.map(g => {
      const id = [page, state.group, g.key].join('/');
      return `<details class="group" data-group="${esc(id)}" ${collapsed.has(id) ? '' : 'open'}><summary><b>${esc(g.label)}</b><small>${list.groupNote ? list.groupNote(g.items) : list.count(g.items.length)}</small></summary>${rows(g.items)}</details>`;
    }).join('');
  visibleTopics = [...new Set((grouped ? groups.flatMap(g => g.items) : items).map(x => list.unit(x)?.id).filter(Boolean))];

  if (activeId && document.activeElement?.id !== activeId) document.getElementById(activeId)?.focus({ preventScroll: true });
}
const periodStart = n => n ? M.addDays(model.today, 1 - Number(n)) : '';

// ---------- Обзор ----------
function home() {
  const scope = ['artist', 'producer'].includes(state.track) ? state.track : '';
  const inScope = u => !scope || track(u) === scope;
  const units = model.required.filter(inScope), p = M.progress(units);
  const trackParam = scope ? { track: [scope] } : {};
  const due = model.queue.filter(c => inScope(c.unit));
  const gaps = model.P.errors.filter(e => e.critical && !e.closed && inScope(model.byId.get(e.unit)));
  const fresh = units.filter(u => u.unlocked && !u.status).sort((a, b) => b.blocks - a.blocks || a.order - b.order);
  const working = units.filter(u => u.status === 1 || u.status === 2);
  const more = (n, name, params) => n > 4 ? `<a class="more-link" href="${link(name, params)}">Показать все · ${n}</a>` : '';
  const mini = (u, sub) => topicLink(u, `<span class="code">${esc(u.id)}</span><span class="row-main"><b>${esc(u.title)}</b><small>${sub}</small></span>`, 'row mini');

  const subjects = Object.entries(model.C.subjects).map(([key, name], order) => ({ key, name, order, ...M.progress(units.filter(u => u.subject === key)) })).filter(s => s.total);
  const sorts = {
    order: ['По программе', s => s.order, 'asc'], progress: ['Больше освоено', s => s.primary / s.total, 'desc'],
    left: ['Больше осталось', s => s.total - s.primary, 'desc'], name: ['По названию', s => s.name, 'asc']
  };
  const by = Object.hasOwn(sorts, state.by) ? state.by : 'order';
  const statuses = STATUS.map((label, i) => ({ label, i, n: units.filter(u => u.status === i).length }));

  return `<div class="segmented" role="group" aria-label="Часть программы">${[['', 'Вся программа'], ['artist', 'Путь артиста'], ['producer', 'Продакшен']].map(([k, v]) => `<button id="track-${k}" data-track="${k}" aria-pressed="${scope === k}">${v}</button>`).join('')}</div>
    <section class="card hero">
      <div><div class="big">${p.secure}<small> из ${p.total}</small></div><p>Темы, освоенные устойчиво. Первично освоено ${p.primary}, практически интегрировано ${p.integrated} из ${p.applicable}.</p>${bar(p)}</div>
      <div><h2>Статусы тем</h2><div class="stack" role="img" aria-label="${esc(statuses.map(s => `${s.label} ${s.n}`).join(', '))}">${statuses.filter(s => s.n).map(s => `<span class="s${s.i}" style="flex-grow:${s.n}" title="${s.label} — ${s.n}"></span>`).join('')}</div>
        <div class="legend">${statuses.map(s => `<a href="${link('topics', { ...trackParam, category: ['Core', 'Advanced'], status: [String(s.i)] })}"><i class="dot s${s.i}"></i>${s.label}<b>${s.n}</b></a>`).join('')}</div></div>
    </section>
    <div class="grid now">
      <section class="card"><h2>Сначала повторить <i>${due.length}</i></h2>
        ${gaps.map(e => `<div class="gap"><b>Критический пробел · ${topicLink(model.byId.get(e.unit), esc(e.unit))}</b>${note(e.note, [])}</div>`).join('')}
        ${due.slice(0, 4).map(c => mini(c.unit, `${DIM[c.dim]} · ${dueText(c.due).toLowerCase()}`)).join('') || empty('На сегодня всё повторено.')}
        ${more(due.length, 'reviews', { ...trackParam })}</section>
      <section class="card"><h2>Можно начать <i>${fresh.length}</i></h2>
        ${fresh.slice(0, 4).map(u => mini(u, esc(u.subjectName) + (u.blocks ? ` · её ждут ${topicsN(u.blocks)}` : ''))).join('') || empty('Сейчас новых открытых тем нет. Восстанови предпосылки из очереди повторений.')}
        ${more(fresh.length, 'topics', { ...trackParam, access: ['open'], status: ['0'] })}</section>
      <section class="card"><h2>В работе <i>${working.length}</i></h2>
        ${working.slice(0, 4).map(u => mini(u, `${STATUS[u.status]} · ${dims(u)}`)).join('') || empty('Начатых и неосвоенных тем нет.')}
        ${more(working.length, 'topics', { ...trackParam, status: ['1', '2'] })}</section>
    </div>
    <section><h2>Модули</h2><div class="grid modules">${model.C.modules.map(m => {
      const rows = units.filter(u => u.module === m.id), mp = M.progress(rows), projects = rows.filter(u => ['PJ', 'RP'].includes(u.subject));
      return `<div class="card"><a class="card-title" href="${link('topics', { ...trackParam, module: [String(m.id)] })}">Модуль ${m.id}. ${esc(m.title)}</a><p class="muted">Первично ${mp.primary} из ${mp.total} · устойчиво ${mp.secure}</p>${bar(mp)}<div class="chips">${projects.map(u => topicChip(u.id)).join('')}</div></div>`;
    }).join('')}</div></section>
    <section class="card"><div class="head"><h2>Направления</h2><label class="select"><span>Порядок</span><select id="by">${Object.entries(sorts).map(([k, v]) => `<option value="${k}" ${k === by ? 'selected' : ''}>${v[0]}</option>`).join('')}</select></label></div>
      <div class="subjects">${M.sortItems(subjects, sorts[by][1], sorts[by][2]).map(s => `<a href="${link('topics', { subject: [s.key] })}"><span>${esc(s.name)}</span><small>первично ${s.primary} из ${s.total} · устойчиво ${s.secure}</small>${bar(s)}</a>`).join('')}</div></section>
    <p class="muted totals">Дней обучения ${new Set(model.P.sessions.map(s => s.date)).size} · ${hours()} · завершено проектов ${model.P.projects.filter(x => x.done).length} · <a href="${link('finish')}">аттестации ${Object.values(model.P.assessments).filter(a => a.passed).length} из 5</a> · дополнительных тем освоено ${model.units.filter(u => !u.required && u.status >= SECURE).length} из ${model.units.length - model.required.length}</p>`;
}

// ---------- Маршрут ----------
function routePage() {
  const target = model.byId.get(state.to);
  const picker = `<button id="pickTarget" class="primary">${target ? 'Выбрать другую тему' : 'Выбрать тему'}</button>`;
  if (!target) {
    const top = model.units.filter(u => u.status < PRIMARY && u.unlocked && u.blocks).sort((a, b) => b.blocks - a.blocks || a.order - b.order).slice(0, 12);
    return `<section class="card"><h2>Как дойти до нужной темы</h2><p class="muted">Выбери цель, например сингл или живой сет. Появится список предпосылок по шагам.</p>${picker}
      <div class="chips">${model.units.filter(u => u.subject === 'RP').map(u => `<a class="chip" href="${link('route', { to: u.id })}"><i class="dot s${u.status}"></i>${esc(u.id)}<span>${esc(u.title)}</span></a>`).join('')}</div></section>
      <section><h2>С чего выгодно начать</h2><p class="muted">Эти темы доступны сейчас, и без них закрыто больше всего других.</p>
      <div class="rows">${top.map(u => topicLink(u, `<span class="code">${esc(u.id)}</span><span class="row-main"><b>${esc(u.title)}</b><small>${esc(u.subjectName)}</small></span><span class="row-side">${statusPill(u)}${pill('Ждут ' + topicsN(u.blocks))}</span>`, 'row')).join('')}</div></section>`;
  }
  const steps = model.pathTo(target.id), before = steps.filter(s => s.unit !== target).length;
  return `<section class="card"><div class="muted">Цель · ${esc(target.id)}</div><h2>${topicLink(target, esc(target.title))}</h2>
    <p>${target.status >= PRIMARY ? 'Тема уже первично освоена. Проверь её сроки повторения.' : before ? `Осталось тем до неё — ${before}.` : 'Предпосылки освоены, тему можно начинать.'}</p><div class="actions">${picker}<a class="button" href="${link('route')}">Сбросить</a></div></section>
    ${M.groupItems(steps.map((s, order) => ({ ...s, order })), s => ({ key: s.level, label: `Шаг ${s.level}`, rank: s.level })).map(g => `<section class="step"><h2>${g.label}${g.key === '1' ? ' · доступно сейчас' : ''}</h2><div class="rows">${g.items.map(({ unit: u }) => topicLink(u, `<span class="code">${esc(u.id)}</span><span class="row-main"><b>${esc(u.title)}</b><small>${esc(u.subjectName)}${u === target ? ' · цель' : ''}</small></span><span class="row-side">${statusPill(u)}</span>`, 'row')).join('')}</div></section>`).join('')}`;
}

// ---------- Выпуск и данные ----------
function finish() {
  const p = M.progress(model.required), A = model.P.assessments, open = model.P.errors.filter(e => e.critical && !e.closed).length;
  const modules = [1, 2, 3, 4].filter(i => A[i]?.passed).length;
  const checks = [
    ['Программа утверждена', model.C.finalized, ''],
    ['Все обязательные темы первично освоены', p.primary === p.total, `${p.primary} из ${p.total}`, link('topics', { category: ['Core', 'Advanced'], status: ['0', '1', '2'] })],
    ['Все обязательные темы устойчиво освоены', p.secure === p.total, `${p.secure} из ${p.total}`, link('topics', { category: ['Core', 'Advanced'], status: ['3', '4'] })],
    ['Нет открытых фундаментальных пробелов', !open, open ? `открыто ${open}` : '', link('topics', { gap: ['critical'] })],
    ['Четыре модульные аттестации', modules === 4, `${modules} из 4`],
    ['Итоговая аттестация', !!A[5]?.passed, '']
  ];
  const plan = ['', 'PJ-001–002 · RP-001–003 · фраза под пульс', 'PJ-003–004 · RP-004–006 · флоу и припев', 'PJ-005–006 · RP-007–008 · контраст песен', 'PJ-007–008 · RP-009–010 · сет и сингл', 'PJ-008 · RP-010 · портфолио, исполнение и выпуск'];
  return `<section class="card"><h2>Условия выпуска</h2><p class="muted">${checks.every(c => c[1]) ? 'Все условия выполнены. Доступна самостоятельная работа артиста.' : `Выполнено ${checks.filter(c => c[1]).length} из ${checks.length}.`}</p>
    ${checks.map(([label, ok, detail, href]) => `<div class="line"><b class="${ok ? 'green' : 'muted'}" aria-label="${ok ? 'Выполнено' : 'Не выполнено'}">${ok ? '✓' : '○'}</b><span>${href && !ok ? `<a href="${href}">${label}</a>` : label}</span><small>${detail}</small></div>`).join('')}</section>
    <section class="card"><h2>Аттестации</h2><p class="muted">На каждой проверяются продакшен и работа артиста.</p>
    ${[1, 2, 3, 4, 5].map(i => {
      const m = M.progress(model.required.filter(u => i === 5 || u.module === i));
      return `<div class="line"><b class="${A[i]?.passed ? 'green' : 'muted'}">${A[i]?.passed ? '✓' : '○'}</b><span>${i === 5 ? 'Итоговая аттестация' : 'Модуль ' + i}<small>${plan[i]}</small>${A[i] ? `<small>${esc(day(A[i].date))} · ${esc(A[i].note)}</small>` : ''}</span><small>${i === 5 ? `устойчиво ${m.secure} из ${m.total}` : `первично ${m.primary} из ${m.total}`}</small></div>`;
    }).join('')}</section>`;
}
function dataPage() {
  return `<section class="card"><h2>Источник прогресса</h2><p>Сайт только показывает данные. Преподаватель сохраняет подтверждённый прогресс в GitHub, а сайт перечитывает его при открытии, возвращении на вкладку и каждые 60 секунд.</p>
    <p class="muted">Файл — <code>${esc(syncSource || sourceURL('data/progress.json'))}</code></p>
    <div class="actions"><button id="export">Скачать JSON</button><button id="copy">Копировать JSON</button></div>
    <p class="muted">Экспорт — резервная копия. Репозиторий публичный, поэтому в нём не должно быть личных сведений, токенов и закрытых ссылок.</p></section>
    <section class="card"><h2>Как считается повторение</h2><p>Интервалы — ${M.INTERVALS.join(' → ')} дней. Критерий закреплён после трёх успешных проверок в разные дни, не раньше назначенного срока.</p>
    <p>${['none', 'bad', 'ok', 'strong'].map((c, i) => `<span class="dims"><i class="dim ${c}">K</i></span> ${['не проверено', 'нужна работа', 'выполнено', 'закреплено'][i]}`).join(' &nbsp; ')}</p>
    <p class="muted">${Object.entries(DIM).map(([k, v]) => `${k} — ${v.toLowerCase()}`).join(', ')}.</p></section>
    <section class="card"><h2>Клавиши</h2><p><kbd>/</kbd> или <kbd>Ctrl</kbd> <kbd>K</kbd> — поиск по всему. <kbd>←</kbd> <kbd>→</kbd> — соседние темы в открытой карточке. <kbd>Esc</kbd> — закрыть.</p></section>`;
}

function renderPage() {
  const activeId = document.activeElement?.id;
  $('#heading').textContent = PAGES[page][0];
  document.title = PAGES[page][0] + ' · Beatmaking Academy';
  $('#nav').innerHTML = Object.entries(PAGES).map(([k, [label, icon]]) => `<a href="${esc(lastHash[k] || hashFor(k))}" data-nav="${k}" ${k === page ? 'aria-current="page"' : ''}><span aria-hidden="true">${icon}</span>${label}${k === 'reviews' && model.queue.length ? `<i>${model.queue.length}</i>` : ''}</a>`).join('');
  $('#notice').hidden = model.C.finalized;
  if (!model.C.finalized) $('#notice').textContent = 'Черновая программа. Состав тем ещё не утверждён.';
  if (LISTS[page]) {
    $('#content').innerHTML = listPage(LISTS[page]);
    updateList();
  } else {
    $('#content').innerHTML = { home, route: routePage, finish, data: dataPage }[page]();
    visibleTopics = [...new Set([...document.querySelectorAll('#content [data-topic]')].map(a => a.dataset.topic))];
  }
  if (activeId) document.getElementById(activeId)?.focus({ preventScroll: true });
}

// ---------- Карточка темы ----------
const drawer = $('#drawer'), notes = new Map();
function openTopic(id, replace = false) {
  const hash = currentHash({ topic: id });
  const depth = history.state?.drawer || 0;
  if (replace) replaceHash(hash);
  else history.pushState({ drawer: depth + 1 }, '', hash);
  handledHash = location.hash;
  state.topic = id;
  syncDrawer();
}
function syncDrawer() {
  if (!model.byId.has(state.topic)) { if (drawer.open) drawer.close(); return; }
  renderDrawer();
  if (!drawer.open) drawer.showModal();
  drawer.scrollTop = 0;
}
// Закрытие крестиком, Esc или кликом снаружи снимает открытые карточки с истории.
drawer.addEventListener('close', () => {
  if (!state.topic) return;
  state.topic = '';
  const depth = history.state?.drawer || 0;
  if (depth) return history.go(-depth);
  replaceHash(currentHash(), null);
});
function renderDrawer() {
  const u = model.byId.get(state.topic), i = visibleTopics.indexOf(u.id);
  const near = (n, label, icon) => `<button data-near="${n}" aria-label="${label}" title="${label}" ${i >= 0 && visibleTopics[i + n] ? '' : 'disabled'}>${icon}</button>`;
  const log = model.journal.filter(r => r.unit === u && r.type !== 'gap').sort((a, b) => b.date.localeCompare(a.date) || b.order - a.order);
  $('#drawerContent').innerHTML = `<div class="drawer-top"><span class="code">${esc(u.id)}</span><span class="spacer"></span>${near(-1, 'Предыдущая тема', '←')}${near(1, 'Следующая тема', '→')}<button data-close aria-label="Закрыть">✕</button></div>
    <h2 id="drawerTitle" tabindex="-1" autofocus>${esc(u.title)}</h2>
    <p class="pills">${statusPill(u)}${u.unlocked ? pill('Открыта') : pill('Ждёт предпосылок', 'lock')}${duePill(u.due)}</p>
    <p class="muted">${esc(u.subjectName)} · модуль ${u.module} · ${CATEGORY[u.category].toLowerCase()} тема${u.started ? ` · начата ${esc(day(u.started))}` : ''}</p>
    ${u.gaps.map(e => `<div class="gap"><b>${e.critical ? 'Критический пробел' : 'Пробел'} · ${esc(day(e.date))}</b>${note(e.note, [])}</div>`).join('')}
    <h3>Что проверяется</h3>
    ${u.criteria.map(c => `<div class="criterion"><i class="dim ${critClass(c)}" aria-hidden="true">${c.dim}</i><div><b>${DIM[c.dim]}</b><p>${esc(c.text)}</p><small>${c.grade === null ? 'Ещё не проверено' : `${GRADE[c.grade]} · серия ${Math.min(3, c.streak)} из 3 · повторить ${esc(day(c.due))}, ${dueText(c.due).toLowerCase()}`}</small></div></div>`).join('')}
    <h3>Предпосылки</h3><div class="chips">${u.prerequisites.map(topicChip).join('') || '<span class="muted">Нет, тему можно начать сразу.</span>'}</div>
    ${u.unlocked ? '' : `<p><a href="${link('route', { to: u.id })}">Показать маршрут к теме</a></p>`}
    ${u.dependents.length ? `<h3>Нужна для тем</h3><div class="chips">${u.dependents.map(topicChip).join('')}</div>` : ''}
    ${u.started ? '<h3>Конспект</h3><details class="notes" data-notes><summary>Читать конспект</summary><div id="notesBody" class="prose"></div></details>' : ''}
    ${log.length ? `<h3>История</h3><p><a href="${link('journal', { unit: u.id })}">Открыть в журнале</a></p>${log.map(r => `<div class="log"><small>${esc(day(r.date))} · ${r.dim ? DIM[r.dim] + ' · оценка ' + r.grade : TYPE[r.type]}</small>${note(r.note, [])}</div>`).join('')}` : ''}`;
}
async function loadNotes() {
  const id = state.topic, body = $('#notesBody');
  if (!notes.has(id)) {
    body.innerHTML = '<p class="muted">Загружаю…</p>';
    try {
      const r = await fetch(sourceURL(`notes/${id.split('-')[0]}/${id}.md`), { cache: 'no-cache', signal: AbortSignal.timeout(15000) });
      if (!r.ok && r.status !== 404) throw Error('HTTP ' + r.status);
      notes.set(id, r.ok ? markdown(await r.text()) : '<p class="muted">Конспекта пока нет. Он появится после первичного освоения темы.</p>');
    } catch {
      if (state.topic === id && $('#notesBody')) $('#notesBody').innerHTML = '<p class="muted">Не удалось загрузить конспект. Проверь связь и открой его ещё раз.</p>';
      return;
    }
  }
  if (state.topic === id && $('#notesBody')) $('#notesBody').innerHTML = notes.get(id);
}

// Небольшой разбор Markdown для конспектов. Весь текст экранируется до разметки.
function markdown(source) {
  const inline = s => s.split(/(`[^`]+`)/).map((part, i) => i % 2 ? `<code>${esc(part.slice(1, -1))}</code>` : esc(part)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')).join('');
  const lines = source.replace(/\r/g, '').split('\n'), out = [];
  const block = /^(#{1,6} |```|\||> |[-*] |\d+\. |---+$)/;
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    const take = test => { const got = []; while (i < lines.length && test(lines[i])) got.push(lines[i++]); return got; };
    let m;
    if (!line.trim()) i++;
    else if (line.startsWith('```')) { i++; out.push(`<pre>${esc(take(l => !l.startsWith('```')).join('\n'))}</pre>`); i++; }
    else if ((m = line.match(/^(#{1,6}) (.*)/))) { i++; if (m[1].length > 1) out.push(`<h4>${inline(m[2])}</h4>`); }
    else if (line.startsWith('|')) {
      const rows = take(l => l.startsWith('|')).filter(l => !/^[|\s:-]+$/.test(l)).map(l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim())));
      out.push(`<div class="table"><table>${rows.map((r, n) => `<tr>${r.map(c => n ? `<td>${c}</td>` : `<th>${c}</th>`).join('')}</tr>`).join('')}</table></div>`);
    } else if (line.startsWith('> ')) out.push(`<blockquote>${take(l => l.startsWith('>')).map(l => inline(l.replace(/^> ?/, ''))).join('<br>')}</blockquote>`);
    else if (/^---+$/.test(line)) { i++; out.push('<hr>'); }
    else if ((m = line.match(/^([-*]|\d+\.) /))) {
      const tag = /\d/.test(m[1]) ? 'ol' : 'ul', mark = tag === 'ol' ? /^\d+\. / : /^[-*] /, items = [];
      while (i < lines.length && (mark.test(lines[i]) || (items.length && /^\s+\S/.test(lines[i])))) {
        if (mark.test(lines[i])) items.push(lines[i].replace(mark, '')); else items[items.length - 1] += ' ' + lines[i].trim();
        i++;
      }
      out.push(`<${tag}>${items.map(x => `<li>${inline(x)}</li>`).join('')}</${tag}>`);
    } else {
      const text = [lines[i++], ...take(l => l.trim() && !block.test(l))];
      out.push(`<p>${text.map(l => inline(l.trimEnd()) + (/ {2}$/.test(l) ? '<br>' : ' ')).join('')}</p>`);
    }
  }
  return out.join('');
}

// ---------- Поиск по всему сайту ----------
const palette = $('#palette');
let paletteMode = 'search', paletteItems = [], paletteIndex = 0;
function openPalette(mode = 'search') {
  if (!model) return;
  paletteMode = mode;
  $('#paletteInput').value = '';
  $('#paletteInput').placeholder = mode === 'pick' ? 'К какой теме идём?' : 'Темы, критерии, записи журнала…';
  updatePalette();
  if (!palette.open) palette.showModal();
  $('#paletteInput').focus();
}
function updatePalette() {
  const words = tokens($('#paletteInput').value), found = text => M.matches(normalize(text), words);
  const score = u => { const id = normalize(u.id + ' ' + u.id.replace('-', '')), title = normalize(u.title); return M.matches(id, words) ? 0 : M.matches(title, words) ? 1 : M.matches(normalize(unitText(u)), words) ? 2 : 3; };
  const topics = words.length ? model.units.filter(u => found(LISTS.topics.text(u))).map(u => ({ u, s: score(u), order: u.order })).sort((a, b) => a.s - b.s || a.order - b.order) : paletteMode === 'pick' ? model.units.filter(u => u.status < PRIMARY).map(u => ({ u })) : [];
  const all = [['Темы', topics.slice(0, paletteMode === 'pick' ? 40 : 12).map(({ u }) => ({ topic: u.id, title: `${u.id} · ${u.title}`, sub: `${u.subjectName} · ${STATUS[u.status]}` }))]];
  if (paletteMode === 'search') {
    all.unshift(['Разделы', Object.entries(PAGES).filter(([, [label]]) => found(label)).map(([k, [label]]) => ({ hash: lastHash[k] || hashFor(k), title: label }))]);
    if (words.length) {
      const entries = model.journal.filter(r => found(LISTS.journal.text(r)));
      const q = $('#paletteInput').value.trim();
      if (topics.length > 12) all[1][1].push({ hash: hashFor('topics', { q }), title: `Все найденные темы · ${topics.length}` });
      all.push(['Журнал', [...M.sortItems(entries, r => r.date, 'desc').slice(0, 5).map(r => ({ hash: hashFor('journal', { q, from: r.date, to: r.date }), title: `${day(r.date)} · ${TYPE[r.type]}${r.unit ? ' · ' + r.unit.id : ''}`, sub: snippet(r.note, words) })),
        ...(entries.length > 5 ? [{ hash: hashFor('journal', { q }), title: `Все найденные записи · ${entries.length}` }] : [])]]);
    }
  }
  paletteItems = all.flatMap(([, items]) => items);
  paletteIndex = 0;
  let n = 0;
  $('#paletteResults').innerHTML = all.filter(([, items]) => items.length).map(([label, items]) => `<div role="group" aria-label="${label}"><h3>${label}</h3>${items.map(x => `<div role="option" id="option-${n}" data-option="${n++}"><b>${highlight(x.title, words)}</b>${x.sub ? `<small>${highlight(x.sub, words)}</small>` : ''}</div>`).join('')}</div>`).join('') || empty('Ничего не найдено. Попробуй часть слова или код темы.');
  markOption();
}
function snippet(text, words) {
  const at = Math.max(0, Math.min(...words.map(w => normalize(text).indexOf(w)).filter(i => i >= 0)) - 40);
  return Number.isFinite(at) ? (at ? '…' : '') + text.slice(at, at + 130) + (text.length > at + 130 ? '…' : '') : text.slice(0, 130);
}
function markOption() {
  document.querySelectorAll('[data-option]').forEach((el, i) => {
    el.setAttribute('aria-selected', i === paletteIndex);
    if (i === paletteIndex) el.scrollIntoView({ block: 'nearest' });
  });
  $('#paletteInput').setAttribute('aria-activedescendant', paletteItems.length ? 'option-' + paletteIndex : '');
}
function chooseOption(i) {
  const item = paletteItems[i];
  if (!item) return;
  palette.close();
  if (paletteMode === 'pick') go(hashFor('route', { to: item.topic }));
  else if (item.topic) openTopic(item.topic);
  else go(item.hash);
}
function go(hash) { linkClicked = true; location.hash = hash; if (hash === handledHash) linkClicked = false; }
$('#paletteInput').addEventListener('input', updatePalette);
$('#paletteInput').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (paletteItems.length) paletteIndex = (paletteIndex + (e.key === 'ArrowDown' ? 1 : -1) + paletteItems.length) % paletteItems.length;
    markOption();
  } else if (e.key === 'Enter') { e.preventDefault(); chooseOption(paletteIndex); }
});

// ---------- События ----------
async function copyText(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); } catch { toast('Браузер не дал доступ к буферу обмена.'); }
}
const progressText = () => JSON.stringify(progressData, null, 2) + '\n';
function exportData() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([progressText()], { type: 'application/json' }));
  a.download = 'progress.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const clearFilters = () => Object.fromEntries(LISTS[page].facets().map(f => [f.key, []]));

document.addEventListener('click', e => {
  if (!e.target.closest('.facet') && openFacet) { openFacet = null; document.querySelectorAll('.facet[open]').forEach(d => { d.open = false; }); }
  if (e.target === drawer) return drawer.close();
  if (e.target === palette) return palette.close();
  const option = e.target.closest('[data-option]');
  if (option) return chooseOption(Number(option.dataset.option));

  const a = e.target.closest('a');
  if (a) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
    if (a.id === 'skip') { e.preventDefault(); $('#heading').focus(); return; }
    if (a.dataset.topic) { e.preventDefault(); if (a.dataset.topic !== state.topic) openTopic(a.dataset.topic); return; }
    if (a.getAttribute('href')?.startsWith('#/')) {
      if (a.getAttribute('href') === handledHash) e.preventDefault(); else linkClicked = true;
    }
    return;
  }
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset, list = LISTS[page];
  if (b.id === 'openSearch') openPalette();
  else if (b.id === 'syncNow') refresh();
  else if (b.id === 'pickTarget') openPalette('pick');
  else if (b.id === 'export') exportData();
  else if (b.id === 'copy') copyText(progressText(), 'JSON скопирован.');
  else if ('close' in d) drawer.close();
  else if (d.near) openTopic(visibleTopics[visibleTopics.indexOf(state.topic) + Number(d.near)], true);
  else if ('track' in d) setState({ track: d.track });
  else if (!list) return;
  else if (d.scope) setState({ scope: d.scope, day: [] });
  else if (d.preset) setState(presetState(list, list.presets[d.preset][1]));
  else if (d.remove) setState({ [d.remove]: state[d.remove].filter(v => v !== d.value) });
  else if (d.view) { savePrefs(page, { view: d.view }); setState({ view: d.view }); }
  else if ('period' in d) { $('#from').value = periodStart(d.period); $('#to').value = ''; setState({ from: periodStart(d.period), to: '' }); }
  else if (d.direction) setSort(sortState().map(([k, dir], i) => [k, i === Number(d.direction) ? (dir === 'desc' ? 'asc' : 'desc') : dir]));
  else if (d.unsort) { setSort(sortState().filter((_, i) => i !== Number(d.unsort))); $('#sort-0').focus({ preventScroll: true }); }
  else if (b.id === 'toggleFilters') { filtersOpen = !filtersOpen; updateList(); }
  else if (b.id === 'reset') {
    $('#search').value = '';
    if (list.dates) { $('#from').value = ''; $('#to').value = ''; }
    setState({ ...clearFilters(), q: '', from: '', to: '' });
    $('#search').focus({ preventScroll: true });
  } else if (b.id === 'collapseAll' || b.id === 'expandAll') {
    document.querySelectorAll('.group').forEach(g => { g.open = b.id === 'expandAll'; });
  } else if (b.id === 'copyList') {
    const { items } = selectList(list);
    copyText(items.map(c => `${c.unit.id} · ${c.dim} — ${c.unit.title}. ${c.text}${c.due ? ` (срок ${c.due}, оценка ${c.grade})` : ''}`).join('\n'), 'Список скопирован.');
  }
});
document.addEventListener('toggle', e => {
  const el = e.target;
  if (el.matches?.('.facet') && el.isConnected) {
    if (el.open) { openFacet = el.dataset.facet; document.querySelectorAll('.facet[open]').forEach(x => { if (x !== el) x.open = false; }); }
    else if (openFacet === el.dataset.facet) openFacet = null;
  } else if (el.matches?.('.group') && el.isConnected) el.open ? collapsed.delete(el.dataset.group) : collapsed.add(el.dataset.group);
  else if (el.matches?.('[data-notes]') && el.open) loadNotes();
}, true);
document.addEventListener('input', e => { if (e.target.id === 'search') setState({ q: e.target.value }); });
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.key) setState({ [t.dataset.key]: t.checked ? [...state[t.dataset.key], t.value] : state[t.dataset.key].filter(v => v !== t.value) });
  else if (t.id === 'group') { savePrefs(page, { group: t.value }); setState({ group: t.value }); }
  else if (t.dataset.sort) {
    const levels = sortState();
    levels[t.dataset.sort] = [t.value, sortDir(LISTS[page], t.value)];
    setSort(levels);
  } else if (t.id === 'addSort' && t.value) {
    // После сортировки по уникальному признаку равных тем не остаётся, поэтому новый уровень встаёт перед ней.
    const list = LISTS[page], levels = sortState(), at = levels.findIndex(([k]) => list.sorts[k].unique);
    levels.splice(at < 0 ? levels.length : at, 0, [t.value, sortDir(list, t.value)]);
    setSort(levels);
  }
  else if (t.id === 'from' || t.id === 'to') setState({ [t.id]: t.value });
  else if (t.id === 'by') setState({ by: t.value === 'order' ? '' : t.value });
});
document.addEventListener('keydown', e => {
  const typing = e.target.matches?.('input,select,textarea');
  if ((e.key === 'k' || e.key === 'л') && (e.ctrlKey || e.metaKey) || e.code === 'Slash' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); openPalette(); }
  else if (drawer.open && !palette.open && !typing && !e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) $(`[data-near="${e.key === 'ArrowLeft' ? -1 : 1}"]`)?.click();
  else if (e.key === 'Escape' && openFacet && !drawer.open && !palette.open) { const key = openFacet; $(`.facet[data-facet="${key}"]`).open = false; $('#facet-' + key).focus(); }
});

// ---------- Загрузка и синхронизация ----------
const CACHE_KEY = 'beatmaking-academy-v2.0-cache:' + location.pathname;
const config = window.ACADEMY_CONFIG || {};
let syncing = false, lastSync = null, syncSource = '';
function sourceURL(path) {
  const host = location.hostname.match(/^([a-z0-9-]+)\.github\.io$/i), first = location.pathname.split('/').filter(Boolean)[0];
  const owner = config.owner || host?.[1];
  const repo = config.repo || (host ? (first && first !== 'index.html' ? first : host[1] + '.github.io') : null);
  return owner && repo ? `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(config.branch || 'main')}/${path}` : path;
}
const setSync = (text, bad = false) => { $('#syncStatus').textContent = text; $('#syncStatus').classList.toggle('bad', bad); };
const when = iso => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw Error('HTTP ' + r.status);
  return r.json();
}
function readCache() { try { return JSON.parse(localStorage.getItem(CACHE_KEY)); } catch { return null; } }
function apply(next) {
  const first = !model;
  progressData = next;
  model = M.build(curriculum, next);
  if (first) return route();
  if (LISTS[page]) { updateList(); $('#nav [data-nav="reviews"]').innerHTML = `<span aria-hidden="true">${PAGES.reviews[1]}</span>${PAGES.reviews[0]}${model.queue.length ? `<i>${model.queue.length}</i>` : ''}`; } else renderPage();
  if (drawer.open && state.topic) { notes.delete(state.topic); renderDrawer(); }
}
async function refresh() {
  if (syncing || !curriculum || location.protocol === 'file:') return;
  syncing = true;
  setSync('Синхронизация…');
  try {
    const url = sourceURL('data/progress.json');
    const next = M.validate(await getJSON(url), curriculum);
    lastSync = new Date().toISOString();
    syncSource = url;
    if (JSON.stringify(next) !== JSON.stringify(progressData)) apply(next);
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ curriculum, progress: next, lastSync, source: url })); } catch {}
    setSync('Обновлено ' + when(lastSync));
  } catch (e) {
    setSync(`Нет связи · ${lastSync ? 'данные от ' + when(lastSync) : 'сохранённой копии нет'} · ${e.message}`, true);
  } finally {
    syncing = false;
  }
  // После полуночи сроки меняются и без новых данных.
  if (model && model.today !== M.localToday()) apply(progressData);
}
async function init() {
  const fail = text => { $('#notice').hidden = false; $('#notice').textContent = text; };
  try {
    if (location.protocol === 'file:') {
      if (!window.ACADEMY_DATA) throw Error('открой сайт через GitHub Pages или локальный сервер');
      curriculum = window.ACADEMY_DATA.curriculum;
      apply(M.validate(window.ACADEMY_DATA.progress, curriculum));
      setSync('Автономный просмотр · без GitHub');
      $('#syncNow').disabled = true;
      return;
    }
    const cached = readCache();
    try {
      curriculum = await getJSON('data/curriculum.json?v=2');
      if (curriculum.version !== '2.0' || !Array.isArray(curriculum.artist_subjects)) throw Error('Загружена старая программа. Обнови страницу через минуту.');
    } catch (e) {
      if (!cached?.curriculum) throw e;
      curriculum = cached.curriculum;
    }
    if (cached?.source === sourceURL('data/progress.json')) {
      try {
        const progress = M.validate(cached.progress, curriculum);
        lastSync = cached.lastSync;
        syncSource = cached.source;
        apply(progress);
      } catch {}
    }
    await refresh();
    if (!model) fail('Прогресс не загрузился, сохранённой копии тоже нет. Проверь связь и нажми кнопку синхронизации.');
    setInterval(refresh, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    addEventListener('online', refresh);
  } catch (e) {
    fail('Ошибка загрузки: ' + e.message);
    setSync('Нет данных', true);
  }
}
history.scrollRestoration = 'manual';
init();
