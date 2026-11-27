#!/usr/bin/env node
/* Headless engine + UI-helper tests — no Obsidian, no DOM.
   Exercises the exported AutoNoteMoverPlugin._engine / ._ui seams.
   Run: node tests/engine.test.mjs */
import Module from 'node:module';

const realRequire = Module.prototype.require;
Module.prototype.require = function (id) {
  if (id === 'obsidian') return {
    Plugin: class {}, PluginSettingTab: class {}, Setting: class {}, Notice: class {},
    Modal: class {}, TFile: class {}, normalizePath: (p) => p, getAllTags: () => [], Scope: class {},
  };
  return realRequire.call(this, id);
};

const ANM = (await import('../main.js')).default;
const E = ANM._engine, U = ANM._ui;

let pass = 0, fail = 0; const failures = [];
const ok = (n, c, x) => { c ? pass++ : (fail++, failures.push({ n, x })) };
const eq = (n, g, w) => ok(n, JSON.stringify(g) === JSON.stringify(w), { g, w });

const DAY = 86400000;
const now = Date.now();
const ctxFor = (over = {}) => ({
  frontmatter: {}, tags: [], basename: 'note', folder: 'Inbox', path: 'Inbox/note.md',
  now, stat: { mtime: now - 30 * DAY, ctime: now, size: 100 }, ...over,
});
const cond = (property, op, value) => ({ property, op, value });

// ---------- file.age with duration operators (1.2.0 fix: was silently false) ----------
{
  const ctx = ctxFor(); // mtime 30 days ago → file.age ≈ 30
  eq('file.age older_than 14d matches a 30-day-old note',
    E.checkCondition(cond('file.age', 'older_than', '14d'), ctx), [true, '']);
  eq('file.age within 14d rejects a 30-day-old note',
    E.checkCondition(cond('file.age', 'within', '14d'), ctx), [false, '']);
  eq('file.age newer_than 14d rejects a 30-day-old note',
    E.checkCondition(cond('file.age', 'newer_than', '14d'), ctx), [false, '']);
  const fresh = ctxFor({ stat: { mtime: now - 5 * DAY, ctime: now, size: 1 } });
  eq('file.age within 14d matches a 5-day-old note',
    E.checkCondition(cond('file.age', 'within', '14d'), fresh), [true, '']);
  eq('file.age older_than 14d rejects a 5-day-old note',
    E.checkCondition(cond('file.age', 'older_than', '14d'), fresh), [false, '']);
  eq('file.age within 2w matches a 5-day-old note',
    E.checkCondition(cond('file.age', 'within', '2w'), fresh), [true, '']);
}
// instant properties unchanged
{
  const ctx = ctxFor();
  eq('file.mtime older_than 14d still matches',
    E.checkCondition(cond('file.mtime', 'older_than', '14d'), ctx), [true, '']);
  const fmCtx = ctxFor({ frontmatter: { due: new Date(now - 30 * DAY).toISOString() } });
  eq('frontmatter date older_than 14d still matches',
    E.checkCondition(cond('due', 'older_than', '14d'), fmCtx), [true, '']);
}
// number operators on file.age unchanged
{
  const ctx = ctxFor();
  eq('file.age gt 14', E.checkCondition(cond('file.age', 'gt', 14), ctx), [true, '']);
  eq('file.age between 7 and 60', E.checkCondition(cond('file.age', 'between', [7, 60]), ctx), [true, '']);
}
// a bare frontmatter number with a duration op keeps its old (false) answer
{
  const ctx = ctxFor({ frontmatter: { count: 30 } });
  eq('frontmatter number older_than stays false (no silent reinterpretation)',
    E.checkCondition(cond('count', 'older_than', '14d'), ctx), [false, '']);
}

// ---------- arrayMove bounds (1.2.0 fix: up-on-first demoted the top rule) ----------
{
  const a = ['r1', 'r2', 'r3']; U.arrayMove(a, 0, -1);
  eq('arrayMove: up on first rule is a no-op', a, ['r1', 'r2', 'r3']);
  const b = ['r1', 'r2', 'r3']; U.arrayMove(b, 2, 3);
  eq('arrayMove: down on last rule is a no-op', b, ['r1', 'r2', 'r3']);
  const c = ['r1', 'r2', 'r3']; U.arrayMove(c, 1, 0);
  eq('arrayMove: normal move up', c, ['r2', 'r1', 'r3']);
  const d = ['r1', 'r2', 'r3']; U.arrayMove(d, 0, 1);
  eq('arrayMove: normal move down', d, ['r2', 'r1', 'r3']);
  const e = ['only']; U.arrayMove(e, 0, -5);
  eq('arrayMove: single element untouched', e, ['only']);
}

// ---------- settle parsing (1.1.3 regression guard) ----------
{
  eq('settleWaitMs: bare number is ms', E.settleWaitMs(2000), 2000);
  eq('settleWaitMs: digits string is ms', E.settleWaitMs('2000'), 2000);
  eq('settleWaitMs: 3s is 3000', E.settleWaitMs('3s'), 3000);
  eq('settleWaitMs: undefined falls back to 2000', E.settleWaitMs(undefined), 2000);
  eq('settleWaitMs: negative clamps to 0', E.settleWaitMs(-5), 0);
}

// ---------- rule shape round-trip ----------
{
  const rule = { folder: 'A', when: [{ kind: 'tag', value: '#x' }] };
  E.applyRuleShape(rule);
  eq('applyRuleShape collapses a single-condition rule to the flat shape', rule, { folder: 'A', tag: '#x' });
  const multi = { folder: 'A', when: [{ kind: 'tag', value: '#x' }, { kind: 'pattern', value: '^ref' }] };
  E.applyRuleShape(multi);
  eq('applyRuleShape keeps multi-condition rules in list shape', multi.when.length, 2);
}

// ---------- exclusion keys ----------
// isExcluded is a plugin method (needs app); both keys are pinned by the
// real-Obsidian suite: tests/e2e/auto-mode.e2e.mjs (exempt-note-mover / exempt-anm).

console.log(JSON.stringify({ pass, fail, failures }, null, 2));
process.exit(fail ? 1 : 0);
