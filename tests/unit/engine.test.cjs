/*
 * Behavior baseline for the rule engine and the plugin's decision/move paths.
 *
 * Runs in plain node (`node --test tests/unit`), no Obsidian, no Xvfb: main.js is
 * loaded with `obsidian` stubbed, and the plugin object is driven directly through
 * decide()/moveNow(). These are the checks a refactor of the engine has to keep green;
 * the real-Obsidian e2e suite stays the check for the UI.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { loadPlugin } = require('../lib/load-plugin.cjs');
const { makeApp } = require('../lib/fake-app.cjs');

const Plugin = loadPlugin();
const E = Plugin._engine;

function makePlugin(app, settings) {
  const p = new Plugin(app, {});
  p.settings = Object.assign({
    trigger_auto_manual: 'Automatic',
    use_regex_to_check_for_tags: false,
    statusBar_trigger_indicator: false,
    folder_tag_pattern: [],
    use_regex_to_check_for_excluded_folder: false,
    excluded_folder: [],
    settle_ms: 2000,
  }, settings);
  p.pending = new Map();
  return p;
}

const ctxOf = (over = {}) => Object.assign({
  frontmatter: {}, tags: [], basename: 'note', folder: 'Inbox', path: 'Inbox/note.md',
  now: Date.UTC(2026, 10, 27, 12, 0, 0), stat: {},
}, over);

/* ---------------------------------------------------------------- dates */

test('dates: ISO date, ISO instant with offset, junk', () => {
  assert.equal(E.parseDateMs('2026-11-17'), new Date(2026, 10, 17).getTime());
  assert.equal(E.parseDateMs('2026-11-18T04:00:00Z'), Date.UTC(2026, 10, 18, 4));
  assert.equal(E.parseDateMs('2026-11-17T22:30:00-06:00'), Date.UTC(2026, 10, 18, 4, 30));
  assert.equal(E.parseDateMs('not a date'), null);
  assert.equal(E.parseDateMs(1700000000000), null, 'bare numbers are values, not dates');
});

test('durations: units, bare number is seconds here, junk is null', () => {
  assert.equal(E.parseDurationMs('14d'), 14 * 86400000);
  assert.equal(E.parseDurationMs('2w'), 14 * 86400000);
  assert.equal(E.parseDurationMs('90m'), 90 * 60000);
  assert.equal(E.parseDurationMs(5), 5000);
  assert.equal(E.parseDurationMs('nope'), null);
});

test('settle delay is read as milliseconds, never as seconds', () => {
  assert.equal(E.settleWaitMs(2000), 2000);
  assert.equal(E.settleWaitMs('2000'), 2000);
  assert.equal(E.settleWaitMs('3s'), 3000);
  assert.equal(E.settleWaitMs('1min'), 60000);
  assert.equal(E.settleWaitMs(undefined), 2000);
  assert.equal(E.settleWaitMs(-5), 0);
});

/* ----------------------------------------------------------- conditions */

test('tag condition is exact equality on the #tag form', () => {
  const ctx = ctxOf({ tags: ['#alpha', '#alpha/beta'] });
  assert.deepEqual(E.checkCondition({ tag: 'alpha' }, ctx), [true, '']);
  assert.deepEqual(E.checkCondition({ tag: '#alpha' }, ctx), [true, '']);
  assert.deepEqual(E.checkCondition({ tag: 'alp' }, ctx), [false, '']);
  assert.deepEqual(E.checkCondition({ tag: 'alpha/beta' }, ctx), [true, '']);
  assert.deepEqual(E.checkCondition({ tag: '' }, ctx), [false, 'empty tag']);
});

test('pattern condition is a regex against the basename', () => {
  const ctx = ctxOf({ basename: '2026-11-17 Dalton Chat' });
  assert.equal(E.checkCondition({ pattern: '^2026-\\d{2}' }, ctx)[0], true);
  assert.equal(E.checkCondition({ pattern: 'Dalton' }, ctx)[0], true);
  assert.equal(E.checkCondition({ pattern: '(' }, ctx)[1], 'bad pattern: Invalid regular expression: /(/: Unterminated group');
});

test('property operators: text, number, list, presence', () => {
  const ctx = ctxOf({ frontmatter: { status: 'Done', n: 5, tags: ['a', 'b'], blank: '' } });
  const hit = (cond) => E.checkCondition(cond, ctx)[0];
  assert.equal(hit({ property: 'status', op: 'equals', value: 'done' }), true, 'equals is case-insensitive');
  assert.equal(hit({ property: 'status', op: 'not_equals', value: 'open' }), true);
  assert.equal(hit({ property: 'status', op: 'contains', value: 'on' }), true);
  assert.equal(hit({ property: 'status', op: 'starts_with', value: 'DO' }), true);
  assert.equal(hit({ property: 'n', op: 'gt', value: 4 }), true);
  assert.equal(hit({ property: 'n', op: 'between', value: [4, 6] }), true);
  assert.equal(hit({ property: 'n', op: 'between', value: [6, 9] }), false);
  assert.equal(hit({ property: 'tags', op: 'in', value: ['x', 'a'] }), true);
  assert.equal(hit({ property: 'tags', op: 'not_in', value: ['x'] }), true);
  assert.equal(hit({ property: 'status', op: 'regex', value: '^d.ne$' }), true);
  assert.equal(hit({ property: 'status', op: 'exists' }), true);
  assert.equal(hit({ property: 'blank', op: 'empty' }), true);
  assert.equal(hit({ property: 'blank', op: 'not_empty' }), false);
  assert.equal(hit({ property: 'gone', op: 'exists' }), false);
  assert.equal(hit({ property: 'gone', op: 'missing' }), true);
  assert.deepEqual(E.checkCondition({ property: 'status', op: 'missing' }, ctx), [false, ''],
    'a present property is not missing, and is not an unknown operator');
});

test('date operators: before/after/on, durations, weekday, month', () => {
  const ctx = ctxOf({ frontmatter: { due: '2026-11-01', when: '2026-11-27' } });
  const hit = (cond) => E.checkCondition(cond, ctx)[0];
  assert.equal(hit({ property: 'due', op: 'before', value: '2026-11-10' }), true);
  assert.equal(hit({ property: 'due', op: 'after', value: '2026-11-10' }), false);
  assert.equal(hit({ property: 'due', op: 'on', value: '2026-11-01' }), true);
  assert.equal(hit({ property: 'due', op: 'older_than', value: '14d' }), true);
  assert.equal(hit({ property: 'when', op: 'newer_than', value: '1d' }), true);
  assert.equal(hit({ property: 'due', op: 'within', value: '90d' }), true);
  assert.equal(hit({ property: 'due', op: 'weekday', value: 'sunday' }), true, '2026-11-01 is a Sunday');
  assert.equal(hit({ property: 'due', op: 'month', value: 'nov' }), true);
});

test('file.* pseudo-properties read the stat, and are null without it', () => {
  const mtime = Date.UTC(2026, 10, 20);
  const ctx = ctxOf({ stat: { mtime, ctime: mtime, size: 42 } });
  assert.equal(E.checkCondition({ property: 'file.mtime', op: 'older_than', value: '5d' }, ctx)[0], true);
  assert.equal(E.checkCondition({ property: 'file.age', op: 'gt', value: 3 }, ctx)[0], true);
  assert.equal(E.checkCondition({ property: 'file.size', op: 'equals', value: 42 }, ctx)[0], true);
  assert.equal(E.checkCondition({ property: 'file.name', op: 'equals', value: 'note' }, ctx)[0], true);
  assert.equal(E.checkCondition({ property: 'file.folder', op: 'equals', value: 'Inbox' }, ctx)[0], true);
  assert.equal(E.checkCondition({ property: 'file.nope', op: 'exists' }, ctx)[0], false);
});

/* ---------------------------------------------------------------- rules */

test('a rule matches on all conditions by default, any when asked', () => {
  const ctx = ctxOf({ tags: ['#alpha'], frontmatter: { status: 'done' } });
  const both = { when: [{ kind: 'tag', value: 'alpha' }, { kind: 'prop', property: 'status', op: 'equals', value: 'done' }] };
  assert.equal(E.ruleMatches(both, ctx), true);
  assert.equal(E.ruleMatches({ ...both, match: 'any' }, ctx), true);
  assert.equal(E.ruleMatches({ ...both, when: [...both.when, { kind: 'tag', value: 'nope' }] }, ctx), false);
  assert.equal(E.ruleMatches({ ...both, when: [...both.when, { kind: 'tag', value: 'nope' }], match: 'any' }, ctx), true);
});

test('a blocker vetoes, and a disabled rule never matches', () => {
  const ctx = ctxOf({ tags: ['#alpha'], frontmatter: { pinned: 'true' } });
  const rule = { when: [{ kind: 'tag', value: 'alpha' }], block: [{ kind: 'prop', property: 'pinned', op: 'equals', value: true }] };
  assert.equal(E.ruleMatches(rule, ctx), false);
  assert.equal(E.ruleMatches({ ...rule, block: [] }, ctx), true);
  assert.equal(E.ruleMatches({ ...rule, block: [], enabled: false }, ctx), false);
});

test('all five stored rule shapes read through ruleConditions', () => {
  const shapes = {
    'when (sheet)': [{ folder: 'A', when: [{ kind: 'tag', value: 'alpha' }] }, [{ tag: 'alpha' }]],
    'conditions (v1)': [{ folder: 'A', conditions: [{ tag: 'alpha' }] }, [{ tag: 'alpha' }]],
    'flat property': [{ folder: 'A', property: 'status', op: 'equals', value: 'done' }, [{ property: 'status', op: 'equals', value: 'done' }]],
    'flat pattern': [{ folder: 'A', pattern: '^ref' }, [{ pattern: '^ref' }]],
    'flat tag': [{ folder: 'A', tag: '#alpha' }, [{ tag: '#alpha' }]],
  };
  for (const [name, [rule, want]] of Object.entries(shapes)) {
    assert.deepEqual(E.ruleConditions(rule), want, name);
  }
  assert.deepEqual(E.ruleConditions({ folder: 'A' }), [], 'no trigger at all');
});

test('applyRuleShape collapses one condition to the flat shape and keeps the rest', () => {
  const one = { folder: 'A', when: [{ kind: 'tag', value: '#alpha' }] };
  E.applyRuleShape(one);
  assert.deepEqual(one, { folder: 'A', tag: '#alpha' });

  const many = { folder: 'A', when: [{ kind: 'tag', value: '#a' }, { kind: 'tag', value: '#b' }] };
  E.applyRuleShape(many);
  assert.equal(many.when.length, 2, 'two conditions stay a list');

  const blocked = { folder: 'A', when: [{ kind: 'tag', value: '#a' }], block: [{ kind: 'tag', value: '#no' }] };
  E.applyRuleShape(blocked);
  assert.equal(blocked.when.length, 1, 'a blocker keeps the list shape');

  const any = { folder: 'A', when: [{ kind: 'tag', value: '#a' }], match: 'any' };
  E.applyRuleShape(any);
  assert.equal(any.when.length, 1, 'match:any keeps the list shape');
});

test('firstMatch is order-sensitive and stops at the first hit', () => {
  const ctx = ctxOf({ tags: ['#alpha'] });
  const a = { folder: 'A', tag: '#alpha' };
  const b = { folder: 'B', tag: '#alpha' };
  assert.equal(E.firstMatch([a, b], ctx), a);
  assert.equal(E.firstMatch([b, a], ctx), b);
  assert.equal(E.firstMatch([], ctx), null);
});

/* ------------------------------------------------- condition shapes */

const U = Plugin._ui;

test('condsOf reads every stored shape as pills, and whenOf maps it back', () => {
  const cases = [
    [{ folder: 'A', when: [{ kind: 'tag', value: '#a' }] }, [{ kind: 'tag', value: '#a' }]],
    [{ folder: 'A', conditions: [{ tag: '#a' }] }, [{ kind: 'tag', value: '#a' }]],
    [{ folder: 'A', tag: '#a' }, [{ kind: 'tag', value: '#a' }]],
    [{ folder: 'A', pattern: '^x' }, [{ kind: 'pattern', value: '^x' }]],
    [{ folder: 'A', property: 'due', op: 'older_than', value: '14d' }, [{ kind: 'prop', property: 'due', op: 'older_than', value: '14d' }]],
    [{ folder: 'A', when: [{ property: 'due', value: 'x' }] }, [{ kind: 'prop', property: 'due', op: 'equals', value: 'x' }]],
  ];
  for (const [rule, want] of cases) {
    assert.deepEqual(E.condsOf(rule), want, JSON.stringify(rule));
    // The two mappers are inverses: a pill that goes through the matcher's shape and
    // back is the same pill.
    for (const pill of want) assert.deepEqual(E.toPill(E.whenOf(pill)), pill);
  }
  assert.deepEqual(E.condsOf({ folder: 'A' }), []);
  assert.deepEqual(E.condsOf({ folder: 'A', when: [{ nope: 1 }] }), [], 'junk is dropped, not rendered');
  assert.deepEqual(E.blockersOf({ folder: 'A', block: [{ tag: '#no' }] }), [{ kind: 'tag', value: '#no' }]);
  assert.deepEqual(E.blockersOf({ folder: 'A' }), []);
});

test('ruleLabel says the same thing for every shape of the same rule', () => {
  const { app } = makeApp({});
  const p = makePlugin(app, {});
  const one = [{ folder: 'A', tag: '#a' }, { folder: 'A', when: [{ kind: 'tag', value: '#a' }] }, { folder: 'A', conditions: [{ tag: '#a' }] }];
  for (const rule of one) assert.equal(p.ruleLabel(rule), 'tag #a');
  assert.equal(p.ruleLabel({ folder: 'A', when: [{ kind: 'tag', value: '#a' }, { kind: 'pattern', value: '^x' }] }), 'tag #a AND name ~ /^x/');
  assert.equal(p.ruleLabel({ folder: 'A', when: [{ kind: 'tag', value: '#a' }, { kind: 'tag', value: '#b' }], match: 'any' }), 'tag #a OR tag #b');
  assert.equal(p.ruleLabel({ folder: 'A', property: 'due', op: 'older_than', value: '14d' }), 'due older_than "14d"');
  assert.equal(p.ruleLabel({ folder: 'A', tag: '#a', block: [{ tag: '#no' }] }), 'tag #a · unless tag #no');
  assert.equal(p.ruleLabel({ folder: 'A' }), '(no trigger)');
});

test('a list-shaped rule is not editable through the flat tag field', () => {
  // The flat inputs can only write `tag`/`pattern`, which the matcher ignores when a
  // `when` list is present: the field would look edited and do nothing.
  const { app } = makeApp({});
  const tab = new U.AnmSettingTab(app, makePlugin(app, {}));
  assert.equal(tab.hasCondition({ folder: 'A', when: [{ kind: 'tag', value: '#a' }] }), true);
  assert.equal(tab.hasCondition({ folder: 'A', conditions: [{ tag: '#a' }] }), true);
  assert.equal(tab.hasCondition({ folder: 'A', property: 'due', value: 'x' }), true);
  assert.equal(tab.hasCondition({ folder: 'A', tag: '#a' }), false, 'a plain tag rule stays editable there');
  assert.equal(tab.hasCondition({ folder: 'A', pattern: '^x' }), false);
});

test('saving a rule in the sheet keeps fields the sheet does not own', async () => {
  const { app } = makeApp({});
  const p = makePlugin(app, {});
  const rule = { folder: 'Archive', tag: '#alpha', enabled: false };
  const m = new U.RuleEditorModal(app, p, rule, null);
  m.folder = 'Archive';
  m.when = [{ kind: 'tag', value: '#alpha' }];
  m.block = [];
  m.match = 'all';
  m.settle = '';
  await m.commit();
  assert.equal(rule.enabled, false, 'enabled:false survives an edit');
  assert.equal(rule.tag, '#alpha');
  assert.equal(rule.when, undefined, 'one condition is still saved flat');
});

test('saving a rule refuses an empty tag and a keyless property', async () => {
  const { app } = makeApp({});
  const p = makePlugin(app, {});
  const base = () => {
    const m = new U.RuleEditorModal(app, p, { folder: 'A' }, null);
    m.folder = 'A'; m.block = []; m.match = 'all'; m.settle = '';
    return m;
  };
  const blankTag = base(); blankTag.when = [{ kind: 'tag', value: '   ' }];
  await assert.rejects(() => blankTag.commit(), /needs a tag/);
  const noKey = base(); noKey.when = [{ kind: 'prop', property: '', op: 'equals', value: 'x' }];
  await assert.rejects(() => noKey.commit(), /needs a key/);
  const badRe = base(); badRe.when = [{ kind: 'pattern', value: '(' }];
  await assert.rejects(() => badRe.commit(), /Bad regular expression/);
  const noFolder = base(); noFolder.folder = '';
  await assert.rejects(() => noFolder.commit(), /destination folder/);
});

test('an unknown condition shape is left alone, not emptied', () => {
  const rule = { folder: 'A', when: [{ kinda: 'wat' }] };
  E.applyRuleShape(rule);
  assert.deepEqual(rule, { folder: 'A', when: [{ kinda: 'wat' }] });

  const kinded = { folder: 'A', when: [{ kind: 'date', value: 'x' }] };
  E.applyRuleShape(kinded);
  assert.deepEqual(kinded, { folder: 'A', when: [{ kind: 'date', value: 'x' }] },
    'a kind this build does not know is not writable flat, so the list stays');
});

test('a condition field this build does not know survives a save', async () => {
  const { app } = makeApp({});
  const p = makePlugin(app, {});
  const rule = { folder: 'A', when: [{ kind: 'tag', value: '#a', from: 'v1.2' }, { kind: 'tag', value: '#b' }] };
  const m = new U.RuleEditorModal(app, p, rule, null);
  m.folder = 'A';
  m.block = [];
  m.match = 'all';
  m.settle = '';
  await m.commit();
  assert.deepEqual(rule.when[0], { kind: 'tag', value: '#a', from: 'v1.2' });
});

test('clear() empties a rule without the form validation blocking it', async () => {
  const { app } = makeApp({});
  const p = makePlugin(app, {});
  const rule = { folder: 'Archive', tag: '#a', enabled: false };
  const m = new U.RuleEditorModal(app, p, rule, null);
  // The old Clear button set folder='' and ran commit(), which throws on an empty
  // folder with nothing catching it: the button did nothing at all.
  m.folder = '';
  await assert.rejects(() => m.commit(), /destination folder/);
  await m.clear();
  assert.deepEqual(rule, { folder: '', enabled: false });
});

test('hasCondition does not block a flat rule that also has a blocker', () => {
  // A flat tag plus a blocker is a rule the matcher honours, and the flat inputs are
  // its only editor: the guard must let it through (it used to say "or a condition").
  const { app } = makeApp({});
  const tab = new U.AnmSettingTab(app, makePlugin(app, {}));
  const rule = { folder: 'A', tag: '#everyone', block: [{ tag: '#no' }] };
  assert.equal(tab.hasCondition(rule), false);
  assert.equal(E.ruleMatches(rule, ctxOf({ tags: ['#everyone'] })), true);
  assert.equal(E.ruleMatches(rule, ctxOf({ tags: ['#everyone', '#no'] })), false);
});

test('missing: a null value counts as absent, an empty string does not', () => {
  // Documented asymmetry, not a preference: frontmatter `key:` parses to null, which
  // valuesFor() reports as "no such value", while `key: ""` is a present empty value.
  const nullVal = ctxOf({ frontmatter: { key: null } });
  const emptyStr = ctxOf({ frontmatter: { key: '' } });
  assert.equal(E.checkCondition({ property: 'key', op: 'missing' }, nullVal)[0], true);
  assert.equal(E.checkCondition({ property: 'key', op: 'missing' }, emptyStr)[0], false);
});

test('every tag reader says the same thing about a note', () => {
  const cache = { tags: { '#inline': 1 }, frontmatter: { tags: ['fm-one', '#fm-two'] } };
  assert.deepEqual(E.tagsOf(cache).sort(), ['#fm-one', '#fm-two', '#inline']);
  assert.deepEqual(E.tagsOf(null), [], 'no metadata yet is no tags, not a throw');
  // The suggestion list and the matcher share this reader, so the tags a user is offered
  // are exactly the tags a rule can match.
  const { app } = makeApp({ files: ['Inbox/a.md', 'Inbox/b.md'],
    caches: { 'Inbox/a.md': cache, 'Inbox/b.md': { tags: { '#b': 1 } } } });
  const offered = Plugin._ui.vaultTags(app)();
  const p = makePlugin(app, {});
  const fromContext = [...new Set(app.vault.getMarkdownFiles().flatMap((f) => p.context(f).tags))].sort();
  assert.deepEqual(offered, fromContext);
  assert.deepEqual(offered, ['#b', '#fm-one', '#fm-two', '#inline']);
});

test('a rule written from a suggested tag matches that note', () => {
  const cache = { tags: { '#inline': 1 }, frontmatter: { tags: ['fm-one'] } };
  const { app } = makeApp({ files: ['Inbox/a.md'], caches: { 'Inbox/a.md': cache } });
  const p = makePlugin(app, { folder_tag_pattern: [] });
  for (const tag of Plugin._ui.vaultTags(app)()) {
    const rule = { folder: 'Archive', tag };
    assert.equal(E.ruleMatches(rule, p.context(app.vault.getAbstractFileByPath('Inbox/a.md'))), true, tag);
  }
});

test('an empty weekday or month is an error, not monday or january', () => {
  // '' is a prefix of every weekday name, so it used to match monday (and january).
  const monday = ctxOf({ frontmatter: { due: '2026-11-23' } });
  assert.deepEqual(E.checkCondition({ property: 'due', op: 'weekday', value: '' }, monday), [false, 'weekday needs a valid value']);
  assert.deepEqual(E.checkCondition({ property: 'due', op: 'month', value: ' ' }, ctxOf({ frontmatter: { due: '2026-01-05' } })), [false, 'month needs a valid value']);
  assert.equal(E.checkCondition({ property: 'due', op: 'weekday', value: 'mon' }, monday)[0], true);
  assert.equal(E.checkCondition({ property: 'due', op: 'weekday', value: 'monday' }, monday)[0], true);
});

test('the operator menu offers what the matcher can do for that key type', () => {
  const keys = [{ key: 'status', count: 2, values: new Map([['done', 1]]) }];
  assert.equal(U.keyTypeOf('status', keys), 'text');
  // v1.2.0: file.age is a duration, so the editor offers date operators (older_than etc.).
  assert.equal(U.keyTypeOf('file.age', keys), 'date');
  assert.equal(U.keyTypeOf('file.size', keys), 'number');
  assert.equal(U.keyTypeOf('file.mtime', keys), 'date');
  assert.equal(U.keyTypeOf('file.ctime', keys), 'date');
  for (const k of ['file.name', 'file.folder', 'file.path', 'file.ext']) assert.equal(U.keyTypeOf(k, keys), 'text', k);
  assert.equal(U.keyTypeOf('', keys), 'text', 'a key not chosen yet');
  // A name is text, so its text operators really work (they were hidden by "date").
  const ctx = ctxOf({ basename: '2026 trip' });
  assert.equal(E.checkCondition({ property: 'file.name', op: 'contains', value: 'trip' }, ctx)[0], true);
  assert.equal(U.opsForType('number').includes('older_than'), false, 'a plain number is not a date');
  // ...and the engine honours what the menu offers for file.age.
  const old = ctxOf({ stat: { mtime: Date.UTC(2026, 9, 28), ctime: Date.UTC(2026, 9, 28), size: 1 } });
  assert.equal(E.checkCondition({ property: 'file.age', op: 'older_than', value: '14d' }, old)[0], true);
  assert.equal(U.opsForType('date').includes('older_than'), true);
});

test('cancelling the property editor leaves the condition as it was', () => {
  // The dialog edited the rule's condition object directly, so Cancel kept the change and
  // the rule sheet's Done then saved a condition the user had backed out of.
  const { app } = makeApp({});
  const p = makePlugin(app, {});
  const cond = { kind: 'prop', property: 'status', op: 'equals', value: 'done' };
  const m = new U.PropertyEditorModal(app, p, cond, null);
  m.cond.property = 'status';
  m.cond.op = 'not_equals';
  m.cond.value = 'archived';
  m.close();
  assert.deepEqual(cond, { kind: 'prop', property: 'status', op: 'equals', value: 'done' },
    'Cancel (close without apply) changes nothing');
  m.apply();
  assert.deepEqual(cond, { kind: 'prop', property: 'status', op: 'not_equals', value: 'archived' },
    'Save writes the edit back');
});

test('nothing in the move path depends on which event fired', () => {
  // schedule()/moveNow() took a `kind` ('created'/'modified'/'renamed'/'cmd'/'preview') that
  // no code ever read; the note is re-decided from fresh metadata when the timer fires.
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'main.js'), 'utf8');
  assert.equal(/moveNow\([^)]*,\s*(?:'|")(?:cmd|preview)/.test(src), false, 'no event-kind argument is passed');
  assert.equal(/pending\.set\([^)]*kind/.test(src), false, 'pending holds a timer, not an unused kind');
});

test('reordering stops at the ends instead of moving the wrong row', () => {
  const m = U.arrayMove;
  const a = ['A', 'B', 'C'];
  m(a, 0, -1);                        // "move up" on the first row
  assert.deepEqual(a, ['A', 'B', 'C'], 'was: A moved down one');
  const b = ['A', 'B', 'C'];
  m(b, 2, 3);
  assert.deepEqual(b, ['A', 'B', 'C'], 'no-op at the last row');
  m(b, 1, 0);
  assert.deepEqual(b, ['B', 'A', 'C'], 'a real move still moves');
  m(b, 0, 2);
  assert.deepEqual(b, ['A', 'C', 'B']);
});

/* -------------------------------------------------- decide / moveNow */

test('a folder is read one way everywhere: no leading or trailing slashes', () => {
  assert.equal(E.trimSlashes('Archive/2025'), 'Archive/2025');
  assert.equal(E.trimSlashes('/Archive/2025/'), 'Archive/2025');
  assert.equal(E.trimSlashes('//A//'), 'A', 'inner slashes are preserved as typed, outer ones are not');
  assert.equal(E.trimSlashes('A/B'), 'A/B');
  assert.equal(E.trimSlashes(''), '');
  assert.equal(E.trimSlashes(undefined), '');
  assert.equal(E.trimSlashes(null), '');
  assert.equal(E.destinationOf('Archive', 'a.md'), 'Archive/a.md');
  assert.equal(E.destinationOf('/Archive/', 'a.md'), 'Archive/a.md');
  assert.equal(E.destinationOf('A/B', 'a.md'), 'A/B/a.md');
  assert.equal(E.destinationOf('', 'a.md'), 'a.md');
});

test('the folder a row shows is the folder the note is actually moved into', async () => {
  for (const folder of ['Archive', '/Archive/', 'A/B/', '']) {
    const { p, file, created, moves } = decideOn(['Inbox/a.md'], { 'Inbox/a.md': { tags: { '#alpha': 1 } } },
      { folder_tag_pattern: [{ folder, tag: '#alpha' }] }, 'Inbox/a.md');
    const row = await p.moveNow(file, false);
    const dir = E.trimSlashes(folder);
    assert.equal(row.toDir, dir, `toDir for ${JSON.stringify(folder)}`);
    assert.equal(row.to, dir || '(root)', `display for ${JSON.stringify(folder)}`);
    assert.equal(row.dest, moves[0].to, `dest for ${JSON.stringify(folder)}`);
    assert.equal(row.dest, dir ? `${dir}/a.md` : 'a.md');
    assert.deepEqual(created, dir ? [dir] : [], `folders created for ${JSON.stringify(folder)}`);
  }
});

test('an existing destination folder is not created again', async () => {
  const { p, file, created, moves } = decideOn(['Inbox/a.md'], { 'Inbox/a.md': { tags: { '#alpha': 1 } } },
    { folder_tag_pattern: [{ folder: 'Archive', tag: '#alpha' }] }, 'Inbox/a.md', ['Archive']);
  await p.moveNow(file, false);
  assert.deepEqual(created, []);
  assert.deepEqual(moves, [{ from: 'Inbox/a.md', to: 'Archive/a.md' }]);
});

test('a collision is detected on the same path the move would use', async () => {
  const { p, file, moves } = decideOn(['Inbox/a.md', 'Archive/a.md'],
    { 'Inbox/a.md': { tags: { '#alpha': 1 } }, 'Archive/a.md': {} },
    { folder_tag_pattern: [{ folder: '/Archive/', tag: '#alpha' }] }, 'Inbox/a.md');
  assert.equal(p.decide(file).reason, 'name collision in Archive');
  assert.equal(await p.moveNow(file, false), null);
  assert.deepEqual(moves, []);
});

function decideOn(files, caches, settings, filePath, folders = []) {
  const { app, created, moves } = makeApp({ files, folders, caches });
  const p = makePlugin(app, settings);
  const file = app.vault.getAbstractFileByPath(filePath);
  return { p, file, decision: p.decide(file), created, moves, app };
}

test('decide: the first matching rule names the destination folder', () => {
  const { decision } = decideOn(['Inbox/a.md'], { 'Inbox/a.md': { frontmatter: { status: 'done' } } },
    { folder_tag_pattern: [{ folder: 'Archive', property: 'status', value: 'done' }] }, 'Inbox/a.md');
  assert.equal(decision.row.note, 'Inbox/a.md');
  assert.equal(decision.row.from, 'Inbox');
  assert.equal(decision.row.to, 'Archive');
});

test('decide: slashes around a rule folder are ignored', () => {
  const { decision } = decideOn(['Inbox/a.md'], { 'Inbox/a.md': { tags: { '#x': 1 } } },
    { folder_tag_pattern: [{ folder: '/Archive/2025/', tag: '#x' }] }, 'Inbox/a.md');
  assert.equal(decision.row.to, 'Archive/2025');
});

test('decide: a note already in place, a collision, no rule, no metadata', () => {
  const settings = { folder_tag_pattern: [{ folder: 'Archive', tag: '#alpha' }] };
  assert.equal(decideOn(['Archive/a.md'], { 'Archive/a.md': { tags: { '#alpha': 1 } } }, settings, 'Archive/a.md').decision.reason, 'already in place');
  assert.equal(decideOn(['Inbox/a.md', 'Archive/a.md'], { 'Inbox/a.md': { tags: { '#alpha': 1 } }, 'Archive/a.md': {} }, settings, 'Inbox/a.md').decision.reason, 'name collision in Archive');
  assert.equal(decideOn(['Inbox/a.md'], { 'Inbox/a.md': { frontmatter: {} } }, settings, 'Inbox/a.md').decision.reason, 'no rule matched');
  assert.equal(decideOn(['Inbox/a.md'], {}, settings, 'Inbox/a.md').decision.reason, 'no metadata yet');
});

test('decide: excluded folders and AutoNoteMover: disable', () => {
  const rule = { folder_tag_pattern: [{ folder: 'Archive', tag: '#alpha' }] };
  assert.equal(decideOn(['Inbox/a.md'], { 'Inbox/a.md': { tags: { '#alpha': 1 } } },
    { ...rule, excluded_folder: [{ folder: 'Inbox' }] }, 'Inbox/a.md').decision.reason, 'excluded folder or AutoNoteMover: disable');
  assert.equal(decideOn(['Inbox/a.md'], { 'Inbox/a.md': { tags: { '#alpha': 1 } } },
    { ...rule, excluded_folder: ['/Inbox/'] }, 'Inbox/a.md').decision.reason, 'excluded folder or AutoNoteMover: disable', 'bare string entry, slashes trimmed');
  assert.equal(decideOn(['Inbox/a.md'], { 'Inbox/a.md': { tags: { '#alpha': 1 }, frontmatter: { AutoNoteMover: 'disable' } } },
    rule, 'Inbox/a.md').decision.reason, 'excluded folder or AutoNoteMover: disable');
  assert.equal(decideOn(['Inbox/a.md'], { 'Inbox/a.md': { tags: { '#alpha': 1 } } },
    { ...rule, excluded_folder: [{ folder: '^Arch.*' }], use_regex_to_check_for_excluded_folder: true }, 'Inbox/a.md').decision.row.to, 'Archive');
});

test('moveNow: creates the folder when missing and moves to the named path', async () => {
  const { p, file, created, moves } = decideOn(['Inbox/a.md'], { 'Inbox/a.md': { frontmatter: { status: 'done' } } },
    { folder_tag_pattern: [{ folder: 'Archive/2025', property: 'status', value: 'done' }] }, 'Inbox/a.md');
  const row = await p.moveNow(file, false);
  assert.equal(row.to, 'Archive/2025');
  assert.deepEqual(created, ['Archive/2025']);
  assert.deepEqual(moves, [{ from: 'Inbox/a.md', to: 'Archive/2025/a.md' }]);
});

test('moveNow: root destination, no folder is created', async () => {
  const { p, file, created, moves } = decideOn(['Inbox/a.md'], { 'Inbox/a.md': { frontmatter: {} } },
    { folder_tag_pattern: [{ folder: '', tag: '' }, { folder: '', property: 'file.folder', op: 'equals', value: 'Inbox' }] }, 'Inbox/a.md');
  const row = await p.moveNow(file, false);
  assert.equal(row.to, '(root)');
  assert.deepEqual(created, []);
  assert.deepEqual(moves, [{ from: 'Inbox/a.md', to: 'a.md' }]);
});

test('plan: every note is decided, skips are counted by reason', () => {
  const { app } = makeApp({
    files: ['Inbox/a.md', 'Archive/b.md', 'Inbox/c.md'],
    caches: { 'Inbox/a.md': { tags: { '#alpha': 1 } }, 'Archive/b.md': { tags: { '#alpha': 1 } }, 'Inbox/c.md': { frontmatter: {} } },
  });
  const p = makePlugin(app, { folder_tag_pattern: [{ folder: 'Archive', tag: '#alpha' }] });
  const { rows, skipped } = p.plan();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].note, 'Inbox/a.md');
  assert.equal(skipped['already in place'], 1);
  assert.equal(skipped['no rule matched'], 1);
});

test('countMatches counts the notes one rule would claim', () => {
  const { app } = makeApp({
    files: ['Inbox/a.md', 'Inbox/b.md', 'Inbox/c.md'],
    caches: { 'Inbox/a.md': { tags: { '#alpha': 1 } }, 'Inbox/b.md': { tags: { '#alpha': 1 } }, 'Inbox/c.md': {} },
  });
  const p = makePlugin(app, {});
  assert.equal(p.countMatches({ tag: '#alpha' }), 2);
});
test('use_regex_to_check_for_tags: off = exact tag, on = regex against each tag (upstream semantics)', () => {
  // Upstream Auto Note Mover: `new RegExp(settingTag)` tested against every tag of the note,
  // tags carrying their leading '#'. The setting was stored and shown but never read.
  const files = ['Inbox/a.md'];
  const meta = { 'Inbox/a.md': { tags: { '#haco/meeting/dalton-chats': 1 } } };
  const rules = [{ folder: 'Meetings', tag: '^#haco/meeting' }];
  assert.equal(decideOn(files, meta, { folder_tag_pattern: rules }, 'Inbox/a.md').decision.reason,
    'no rule matched', 'off: the regex source is compared as a literal tag');
  const on = decideOn(files, meta, { folder_tag_pattern: rules, use_regex_to_check_for_tags: true }, 'Inbox/a.md');
  assert.equal(on.decision.row.to, 'Meetings', 'on: ^#haco/meeting matches a nested tag');
  // An exact tag still works with regex on (it is its own regex), as upstream.
  const exact = decideOn(files, meta, { folder_tag_pattern: [{ folder: 'D', tag: '#haco/meeting/dalton-chats' }],
    use_regex_to_check_for_tags: true }, 'Inbox/a.md');
  assert.equal(exact.decision.row.to, 'D');
  // Preview counts use the same context, so they follow the setting too.
  assert.equal(on.p.countMatches(rules[0]), 1);
  // Engine level: a bad regex is a reported non-match, never a throw.
  const ctx = ctxOf({ tags: ['#alpha'], tagRegex: true });
  assert.deepEqual(E.checkCondition({ tag: '(' }, ctx)[0], false);
  assert.match(E.checkCondition({ tag: '(' }, ctx)[1], /bad tag regex/);
  assert.equal(E.checkCondition({ tag: 'alp' }, ctx)[0], true, 'unanchored, like upstream');
  assert.equal(E.checkCondition({ tag: '^#alpha$' }, ctx)[0], true);
  assert.equal(E.checkCondition({ tag: '^#beta$' }, ctx)[0], false);
  assert.deepEqual(E.checkCondition({ tag: '  ' }, ctx), [false, 'empty tag']);
  assert.equal(E.checkCondition({ tag: 'alp' }, ctxOf({ tags: ['#alpha'] }))[0], false, 'off by default');
});
