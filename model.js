'use strict';
// Расчёты трекера и работа со списками. Без DOM, поэтому файл можно проверять в Node: node --test
(function (root) {
  const INTERVALS = [1, 3, 7, 14, 30, 60];
  const STATUS = ['Не начато', 'Изучается', 'Понято', 'Первично освоено', 'Закрепляется', 'Устойчиво освоено', 'Интегрировано'];
  const PRIMARY = 3, SECURE = 5, INTEGRATED = 6;

  // ---------- Даты ----------
  function localToday(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function addDays(s, n) {
    const d = new Date(s + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

  // ---------- Проверка progress.json, схема 1 ----------
  function validate(p, C, today = localToday()) {
    const isMap = v => v && typeof v === 'object' && !Array.isArray(v);
    if (!p || p.schema !== 1 || !isMap(p.started) || !isMap(p.assessments) ||
        !['reviews', 'integrations', 'sessions', 'projects', 'errors'].every(k => Array.isArray(p[k]))) {
      throw Error('Неверный формат progress.json');
    }
    const units = new Map(C.units.map(u => [u.id, u]));
    const date = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) &&
      new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s && s <= today;
    const text = v => typeof v === 'string' && v.trim();
    const bool = v => typeof v === 'boolean';

    for (const [id, d] of Object.entries(p.started)) if (!units.has(id) || !date(d)) throw Error('Некорректная начатая ИЕ');
    for (const r of p.reviews) {
      if (!r || !text(r.id) || !units.has(r.unit) || !Object.hasOwn(units.get(r.unit).criteria, r.dim) || !date(r.date) ||
          !Number.isInteger(r.grade) || r.grade < 0 || r.grade > 3 || !text(r.note) || !p.started[r.unit] || p.started[r.unit] > r.date) {
        throw Error('Некорректная запись проверки: ' + (r?.unit || ''));
      }
    }
    for (const r of p.integrations) if (!units.has(r?.unit) || !date(r.date) || !text(r.note)) throw Error('Некорректная интеграция');
    for (const r of p.sessions) if (!text(r?.id) || !date(r.date) || !text(r.note) || !Number.isInteger(r.minutes) || r.minutes < 1 || r.minutes > 1440) throw Error('Некорректная сессия');
    for (const r of p.projects) if (!text(r?.id) || !date(r.date) || !text(r.title) || typeof r.note !== 'string' || !bool(r.done)) throw Error('Некорректный проект');
    for (const r of p.errors) if (!text(r?.id) || !date(r.date) || !units.has(r.unit) || !text(r.note) || !bool(r.critical) || !bool(r.closed)) throw Error('Некорректный пробел');
    for (const [k, r] of Object.entries(p.assessments)) if (!['1', '2', '3', '4', '5'].includes(k) || !date(r?.date) || !text(r.note) || !bool(r.passed)) throw Error('Некорректная аттестация');
    const ids = [...p.reviews, ...p.sessions, ...p.projects, ...p.errors].map(r => r.id);
    if (new Set(ids).size !== ids.length) throw Error('Повторяющиеся ID событий');
    return p;
  }

  // ---------- Состояние критерия по регламенту 03 ----------
  // reviews — проверки одного критерия в порядке дат.
  function criterionState(reviews) {
    let step = 0, streak = 0, grade = null, due = null, passed = false, lastFailure = null;
    for (const r of reviews) {
      if (r.grade < 2) {
        streak = 0;
        step = r.grade === 0 ? 0 : Math.max(0, step - 1);
        due = addDays(r.date, INTERVALS[step]);
        lastFailure = r.date;
      } else if (!passed) {
        passed = true;
        step = 0;
        due = addDays(r.date, 1);
      } else if (due && r.date >= due) {
        step = Math.min(INTERVALS.length - 1, step + (r.grade === 3 ? 2 : 1));
        streak++;
        due = addDays(r.date, INTERVALS[step]);
      }
      grade = r.grade;
    }
    return { grade, step, streak, due, lastFailure, count: reviews.length, last: reviews.at(-1)?.date ?? null };
  }

  function unitStatus(criteria, started, integrations) {
    const has = d => criteria.some(c => c.dim === d);
    if (!started && !criteria.some(c => c.count)) return 0;
    if (!criteria.every(c => c.grade !== null && c.grade >= 2)) {
      const theory = criteria.filter(c => c.dim === 'K' || c.dim === 'U');
      return theory.length && theory.every(c => c.grade >= 2) ? 2 : 1;
    }
    if (criteria.every(c => c.streak >= 3)) {
      const applied = integrations.some(r => criteria.every(c => !c.lastFailure || r.date > c.lastFailure));
      return applied && (has('P') || has('T')) ? INTEGRATED : SECURE;
    }
    return criteria.some(c => c.count > 1) ? 4 : PRIMARY;
  }

  // ---------- Полная модель для интерфейса ----------
  function build(C, P, today = localToday()) {
    const reviewsBy = new Map();
    for (const r of P.reviews) {
      const key = r.unit + '/' + r.dim;
      if (!reviewsBy.has(key)) reviewsBy.set(key, []);
      reviewsBy.get(key).push(r);
    }
    // Сортировка устойчивая: внутри даты сохраняется порядок массива.
    for (const list of reviewsBy.values()) list.sort((a, b) => a.date.localeCompare(b.date));

    const units = C.units.map((src, order) => {
      const subject = src.id.split('-')[0];
      const criteria = Object.entries(src.criteria).map(([dim, text]) => ({ dim, text, ...criterionState(reviewsBy.get(src.id + '/' + dim) || []) }));
      const dates = criteria.map(c => c.due).filter(Boolean).sort();
      const grades = criteria.map(c => c.grade).filter(g => g !== null);
      return {
        id: src.id, title: src.title, module: src.module, category: src.category, prerequisites: src.prerequisites,
        order, subject, subjectName: C.subjects[subject] || subject,
        required: src.category !== 'Elective', artist: C.artist_subjects.includes(subject),
        criteria, started: P.started[src.id] || null,
        status: unitStatus(criteria, P.started[src.id], P.integrations.filter(r => r.unit === src.id)),
        due: dates[0] ?? null,
        last: criteria.map(c => c.last).filter(Boolean).sort().at(-1) ?? null,
        weakest: grades.length ? Math.min(...grades) : null,
        checks: criteria.reduce((n, c) => n + c.count, 0),
        gaps: P.errors.filter(e => e.unit === src.id && !e.closed),
        dependents: []
      };
    });
    const byId = new Map(units.map(u => [u.id, u]));
    for (const u of units) {
      for (const id of u.prerequisites) byId.get(id)?.dependents.push(u.id);
      u.missing = u.prerequisites.filter(id => !(byId.get(id)?.status >= PRIMARY));
      u.unlocked = u.missing.length === 0;
      u.critical = u.gaps.some(e => e.critical);
      u.priority = u.critical ? 0 : u.required ? 1 : 2;
    }

    // Темы без первичного освоения, которые нужны для данной. Шаг 1 можно учить сразу.
    function pathTo(id) {
      const levels = new Map();
      const visit = x => {
        if (levels.has(x)) return levels.get(x);
        const u = byId.get(x);
        if (!u || u.status >= PRIMARY) return 0;
        const level = 1 + Math.max(0, ...u.prerequisites.map(visit));
        levels.set(x, level);
        return level;
      };
      visit(id);
      return [...levels].map(([x, level]) => ({ unit: byId.get(x), level })).sort((a, b) => a.level - b.level || a.unit.order - b.unit.order);
    }
    for (const u of units) u.blocks = 0;
    for (const u of units) if (!u.unlocked) for (const { unit } of pathTo(u.id)) if (unit !== u) unit.blocks++;

    const checks = units.flatMap(u => u.criteria.map(c => ({ ...c, key: u.id + '/' + c.dim, unit: u })))
      .sort((a, b) => a.unit.priority - b.unit.priority || (a.due ?? '9').localeCompare(b.due ?? '9') || (a.grade ?? 9) - (b.grade ?? 9));
    checks.forEach((c, i) => { c.order = i; });
    const queue = checks.filter(c => c.due && c.due <= today);

    const journal = [
      ...P.reviews.map(r => ({ type: 'review', id: r.id, date: r.date, unit: byId.get(r.unit), dim: r.dim, grade: r.grade, note: r.note })),
      ...P.sessions.map(r => ({ type: 'session', id: r.id, date: r.date, minutes: r.minutes, note: r.note })),
      ...P.errors.map(r => ({ type: 'gap', id: r.id, date: r.date, unit: byId.get(r.unit), note: r.note, critical: r.critical, state: r.closed ? 'closed' : 'open' })),
      ...P.projects.map(r => ({ type: 'project', id: r.id, date: r.date, title: r.title, note: r.note, state: r.done ? 'closed' : 'open' })),
      ...P.integrations.map((r, i) => ({ type: 'integration', id: 'integration-' + i, date: r.date, unit: byId.get(r.unit), note: r.note })),
      ...Object.entries(P.assessments).map(([k, r]) => ({ type: 'assessment', id: 'assessment-' + k, date: r.date, title: k === '5' ? 'Итоговая аттестация' : 'Аттестация · модуль ' + k, note: r.note, state: r.passed ? 'closed' : 'open' }))
    ];
    journal.forEach((r, i) => { r.order = i; });

    const required = units.filter(u => u.required);
    return { C, P, today, units, byId, required, checks, queue, journal, pathTo };
  }

  function progress(units) {
    return {
      total: units.length,
      primary: units.filter(u => u.status >= PRIMARY).length,
      secure: units.filter(u => u.status >= SECURE).length,
      integrated: units.filter(u => u.status === INTEGRATED).length,
      applicable: units.filter(u => u.criteria.some(c => c.dim === 'P' || c.dim === 'T')).length
    };
  }

  // ---------- Поиск, фильтры, сортировка, группы ----------
  const normalize = s => String(s ?? '').toLowerCase().replace(/ё/g, 'е');
  const tokens = q => [...new Set(normalize(q).split(/\s+/).filter(Boolean))];
  const matches = (text, words) => words.every(w => text.includes(w));

  // Внутри фильтра действует «или», между фильтрами — «и».
  function applyFacets(items, facets, state, except) {
    const active = facets.filter(f => f.key !== except && state[f.key]?.length);
    return active.length ? items.filter(x => active.every(f => [].concat(f.get(x)).some(v => state[f.key].includes(String(v))))) : items;
  }
  function facetCounts(items, facets, state) {
    return Object.fromEntries(facets.map(f => {
      const counts = {};
      for (const x of applyFacets(items, facets, state, f.key)) for (const v of new Set([].concat(f.get(x)))) counts[v] = (counts[v] || 0) + 1;
      return [f.key, counts];
    }));
  }
  const compare = (a, b) => typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'ru', { numeric: true });
  // Пустые значения всегда в конце, равные сохраняют исходный порядок.
  // Каждый уровень { get, dir } упорядочивает элементы, равные по предыдущим.
  function sortLevels(items, levels) {
    return items.map(x => [x, levels.map(l => l.get(x))]).sort(([a, va], [b, vb]) => {
      for (let i = 0; i < levels.length; i++) {
        const x = va[i], y = vb[i];
        const diff = x == null || y == null ? (x == null) - (y == null) : (levels[i].dir === 'desc' ? -1 : 1) * compare(x, y);
        if (diff) return diff;
      }
      return a.order - b.order;
    }).map(([x]) => x);
  }
  const sortItems = (items, get, dir) => sortLevels(items, [{ get, dir }]);
  function groupItems(items, get) {
    const groups = new Map();
    for (const x of items) {
      const g = get(x), key = String(g.key);
      if (!groups.has(key)) groups.set(key, { ...g, key, items: [] });
      groups.get(key).items.push(x);
    }
    return [...groups.values()].sort((a, b) => compare(a.rank ?? a.key, b.rank ?? b.key));
  }

  const api = { INTERVALS, STATUS, PRIMARY, SECURE, INTEGRATED, localToday, addDays, daysBetween, validate, criterionState, build, progress, normalize, tokens, matches, applyFacets, facetCounts, sortItems, sortLevels, groupItems };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AcademyModel = api;
})(globalThis);
