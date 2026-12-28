'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../model.js');

const read = name => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', name + '.json'), 'utf8'));
const C = read('curriculum');
const empty = () => ({ schema: 1, started: {}, reviews: [], integrations: [], sessions: [], projects: [], assessments: {}, errors: [] });
const attempts = list => list.map(([date, grade]) => ({ date, grade }));

test('интервалы и серия совпадают с примером регламента 03', () => {
  const run = list => { const s = M.criterionState(attempts(list)); return [s.due, s.streak]; };
  const log = [['2026-01-01', 2], ['2026-01-02', 2], ['2026-01-05', 3], ['2026-01-19', 2]];
  assert.deepEqual(run(log.slice(0, 1)), ['2026-01-02', 0]);
  assert.deepEqual(run(log.slice(0, 2)), ['2026-01-05', 1]);
  assert.deepEqual(run(log.slice(0, 3)), ['2026-01-19', 2]);
  assert.deepEqual(run(log), ['2026-02-18', 3]);
  assert.deepEqual(run([...log.slice(0, 3), ['2026-01-19', 0]]), ['2026-01-20', 0]);
});

test('ранний успех не двигает срок, ранняя ошибка учитывается', () => {
  const base = [['2026-01-01', 2], ['2026-01-02', 2]];
  const early = M.criterionState(attempts([...base, ['2026-01-03', 2]]));
  assert.deepEqual([early.due, early.streak], ['2026-01-05', 1]);
  const failed = M.criterionState(attempts([...base, ['2026-01-03', 1]]));
  assert.deepEqual([failed.due, failed.streak], ['2026-01-04', 0]);
});

test('действующий progress.json проходит проверку, чужие ID отклоняются', () => {
  assert.ok(M.validate(read('progress'), C, '2999-01-01'));
  assert.throws(() => M.validate({ ...empty(), started: { 'XX-999': '2026-01-01' } }, C));
  assert.throws(() => M.validate({ ...empty(), schema: 2 }, C));
});

test('тема открывается после первичного освоения предпосылок', () => {
  const target = C.units.find(u => u.prerequisites.length === 1 && !C.units.find(x => x.id === u.prerequisites[0]).prerequisites.length);
  const pre = C.units.find(u => u.id === target.prerequisites[0]);
  const p = empty();
  let m = M.build(C, p, '2026-01-01');
  assert.equal(m.byId.get(target.id).unlocked, false);
  assert.deepEqual(m.pathTo(target.id).map(s => [s.unit.id, s.level]), [[pre.id, 1], [target.id, 2]]);
  p.started[pre.id] = '2026-01-01';
  p.reviews = Object.keys(pre.criteria).map(dim => ({ id: dim, unit: pre.id, dim, date: '2026-01-01', grade: 2, note: 'x' }));
  m = M.build(C, p, '2026-01-01');
  assert.equal(m.byId.get(target.id).unlocked, true);
  assert.deepEqual(m.pathTo(target.id).map(s => s.unit.id), [target.id]);
});

test('фильтры, счётчики, сортировка и группы', () => {
  const items = [{ order: 0, a: 'x', n: null }, { order: 1, a: 'y', n: 2 }, { order: 2, a: 'x', n: 1 }];
  const facets = [{ key: 'a', get: i => i.a }, { key: 'n', get: i => String(i.n) }];
  assert.equal(M.applyFacets(items, facets, { a: ['x'] }).length, 2);
  assert.deepEqual(M.facetCounts(items, facets, { a: ['x'] }), { a: { x: 2, y: 1 }, n: { null: 1, 1: 1 } });
  assert.deepEqual(M.sortItems(items, i => i.n, 'asc').map(i => i.order), [2, 1, 0]);
  assert.deepEqual(M.sortItems(items, i => i.n, 'desc').map(i => i.order), [1, 2, 0]);
  const levels = dir => [{ get: i => i.a, dir: 'asc' }, { get: i => i.n, dir }];
  assert.deepEqual(M.sortLevels([...items, { order: 3, a: 'x', n: 5 }], levels('desc')).map(i => i.order), [3, 2, 0, 1]);
  assert.deepEqual(M.sortLevels([...items, { order: 3, a: 'x', n: 5 }], levels('asc')).map(i => i.order), [2, 3, 0, 1]);
  assert.deepEqual(M.groupItems(items, i => ({ key: i.a })).map(g => [g.key, g.items.length]), [['x', 2], ['y', 1]]);
  assert.ok(M.matches(M.normalize('Ещё Флоу'), M.tokens('флоу ЕЩЕ')));
});

test('зависимости: нет циклов, поздних модулей и расхождений с документами', () => {
  const units = new Map(C.units.map(u => [u.id, u]));
  const doc = name => fs.readFileSync(path.join(__dirname, '..', 'academy', name), 'utf8');
  const program = doc('01_Master_Curriculum.md'), map = doc('04_Knowledge_Dependency_Map.md');
  const done = new Set();
  const visit = (id, trail) => {
    assert.ok(!trail.includes(id), 'цикл: ' + [...trail, id].join(' → '));
    if (done.has(id)) return;
    for (const p of units.get(id).prerequisites) visit(p, [...trail, id]);
    done.add(id);
  };
  const list = ids => ids.join(', ') || '—';
  for (const u of C.units) {
    for (const id of u.prerequisites) {
      const p = units.get(id);
      assert.ok(p, `${u.id}: нет темы ${id}`);
      assert.ok(p.module <= u.module, `${u.id} ждёт ${id} из более позднего модуля`);
      assert.ok(p.category !== 'Elective' || u.category === 'Elective', `${u.id} ждёт дополнительную ${id}`);
    }
    assert.equal(new Set(u.prerequisites).size, u.prerequisites.length, u.id);
    visit(u.id, []);
    const section = program.slice(program.indexOf(`### ${u.id} · `)).split('\n')[2];
    assert.ok(section.endsWith('Предпосылки ' + list(u.prerequisites)), `01: ${u.id}`);
    const next = C.units.filter(x => x.prerequisites.includes(u.id)).map(x => x.id);
    assert.ok(map.includes(`| ${u.id} · ${u.title} | ${list(u.prerequisites)} | ${list(next)} |`), `04: ${u.id}`);
  }
});
