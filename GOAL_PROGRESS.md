# GOAL_PROGRESS — architecture entropy reduction (ANM+)

Branch `goal/architecture-governance`, base `759f656` (v1.1.3), isolated worktree
`/root/workspace/worktrees/anm-plus-goal`. No push, no deploy, live vault untouched.

Budget: ~4 closed-loop rounds. Every round = scan → inventory → options → lowest total
complexity → baseline test → full migration → delete replaced code → review → verify →
anti-regression constraint → record.

## 0. Behavior baseline (established before any edit)

| Gate | Command | Result |
| --- | --- | --- |
| build | `npm run build` | PASS — `ok auto-note-mover-plus 1.1.3 (min app 1.4.0)` |
| e2e | `npm test` | suggest-layering 71/71; auto-mode 9/10 (1 flaky: "a note untouched since before launch is not swept at startup", passes 10/10 on two standalone reruns) |

The flaky check is timing-only: Obsidian's initial metadata index races the assertion. It is
recorded, not fixed here (test-side tolerance, no product behavior involved).

Unit baseline: none existed; the engine was only reachable from inside Obsidian. Round 1
adds `tests/unit/` (node, `obsidian` stubbed) on the existing `_engine`/`_ui` seam so the
refactors below have a fast, deterministic net.

## 1. Architecture map

One file, `main.js` (1,731 lines), four sections separated by banner comments; no build step,
no dependencies. That layout is the de-facto module boundary.

| Section | Lines | Owns | Depends on |
| --- | --- | --- | --- |
| Engine | 32–356 | rule model: `checkCondition`, `ruleMatches`, `firstMatch`, `ruleConditions`, `whenOf`, `applyRuleShape`, date/duration parsing | nothing (pure) — good |
| Plugin | 362–570 | settings load/save, event wiring, debounce (`schedule`/`pending`), exclusion, decision (`decide`), move (`moveNow`), whole-vault plan/preview | `obsidian`, Engine |
| UI: modals | 578–784, 1310–1721 | PreviewModal, RuleEditorModal, PropertyEditorModal, ConditionModal, suggestion list | Plugin (via `plugin.*`), Engine helpers |
| UI: settings tab | 838–1217 | settings pane, pill rows, classic rows, layout switch | Plugin |
| UI helpers | 786–836 | `keepScroll`, `closeSuggest`, `vaultFolders`, `vaultTags`, `arrayMove` | `obsidian` |
| Pills/formatting | 1223–1254 | `pillConds`, `pillBlockers`, `pillText`, `PILL_GLYPH` | Engine shapes |

Dependency direction is clean top-down (Engine ← Plugin ← UI); no cycles, no UI import in the
engine. The entropy is not in the layering — it is in *duplicated representations* below.

## 2. Dependency map (call graph, engine seam)

```
checkCondition ──> valuesFor, parseWhenMs, parseDurationMs, eqValues, weekdayOf, monthOf
ruleMatches    ──> whenOf, ruleConditions, checkCondition
firstMatch     ──> ruleMatches
ruleConditions ──> whenOf
applyRuleShape ──> (rule object in place)

Plugin.decide      ──> context, isExcluded, firstMatch, ruleLabel
Plugin.schedule    ──> context, firstMatch, settleWaitMs
Plugin.moveNow     ──> decide
Plugin.countMatches──> context, ruleMatches          (UI live count)
Plugin.plan/preview──> decide, moveNow
RuleEditorModal    ──> toRule, commit, applyRuleShape, countMatches, pillConds/pillBlockers
SettingsTab        ──> attachSuggest, vaultFolders/vaultTags, ruleLabel, hasCondition, arrayMove
ConditionModal     ──> (writes rule fields directly — parallel writer, see D4)
```

## 3. State-ownership map

| State | Owner | Readers | Notes |
| --- | --- | --- | --- |
| `settings` (data.json) | `loadSettings`/`saveSettings` | all UI, Engine via ctx | `DEFAULTS` covers 7 keys |
| `settings.rule_ui` | **nobody** | `uiMode()` | no DEFAULTS entry, read only in UI → hidden default (V6) |
| `pending` Map (path→timer) | Plugin | schedule/onunload | single owner, correct |
| `activeSuggest` | module-level singleton | attachSuggest/closeSuggest | one owner for "one list on screen" |
| rule object fields | **3 writers**: RuleEditorModal, ConditionModal, classic rows | Engine, labels | the core entropy (D4, V3) |
| `this.when/block/match/folder/settle` | RuleEditorModal draft | commit | draft → `applyRuleShape` → rule |

## 4. Duplicate-implementation inventory

| ID | Duplicate | Evidence (file:line) | Status |
| --- | --- | --- | --- |
| D1 | Folder path normalization written 2×, and destination join written 2× | `main.js:478` (exclude compare), `495` (rule target), `497` (dest), `528-530` (moveNow recomputes dest from the *display* string `row.to`) | FIXED r2 |
| D2 | Condition-shape mapping in 3 flavours: `ruleConditions` (canonical read) + `pillConds` (re-implemented the same fallback chain) + `pillBlockers` (byte-identical to `pillConds` modulo source list); inverse mapper `whenOf` | was `297-310`, `1225-1246`; now one pair `whenOf`/`toPill` + `condsOf`/`blockersOf` | FIXED r3 |
| D3 | Tag extraction from metadata cache written 2× (getAllTags + `Object.keys(cache.tags)` fallback) | was `458-459` (`context`), `827-829` (`vaultTags`); now one `tagsOf(cache)` | FIXED r4 |
| D4 | Two editors write the same rule object: `RuleEditorModal` (sheet, native shapes) and `ConditionModal` (flat form + raw JSON textareas) | `1310-1493` vs `1598-1721`; both delete `tag/pattern`, both own `property/op/value/conditions/block/settle` | PENDING-CONFIRMATION |
| D5 | Two presentations of one condition: `describeCond` (labels in preview/classic rows) and `pillText` (pills) | `572-576`, `1248-1254` | DEFERRED — different output formats, both have callers; merging would merge different concepts |
| D6 | Op taxonomy in 5 lists: `OPS` + `TEXT_OPS`/`NUMBER_OPS`/`DATE_OPS`/`BOOL_OPS` | `32-37`, `1279-1285` | DEFERRED — per-type filters are a real requirement, not duplication; deriving them needs a type tag on all 27 ops (speculative) |
| D7 | Export seam lists `ruleConditions`/`applyRuleShape` twice (`_ui` and `_engine`) | `1724-1730` | FIXED r1 (single `_engine`, `_ui` only UI) |
| D8 | Key handling in `attachSuggest` twice: capture-phase window listener **and** an Obsidian `Scope` | `706-713` + `741-742` vs `743-751` | DEFERRED — needs e2e keyboard coverage; see task pool |
| D9 | `hasCondition` was a fourth predicate for "does this rule have a condition": it ignored `when`, and its two call sites used yet another ad-hoc test | `1213` (old), guards at `1009/1033` | FIXED r3 |
| D10 | An event `kind` ('created'/'modified'/'renamed'/'cmd'/'preview') threaded through `schedule` → `pending` → `moveNow` and never read | old `schedule(file, kind)`, `moveNow(file, kind, notify)`, `pending.set(path,{timer,kind})` | FIXED r7 (deleted) |

## 5. Convention-deviation inventory

| ID | Deviation | Evidence | Status |
| --- | --- | --- | --- |
| V1 | `use_regex_to_check_for_tags` is a live setting that the engine never reads: tag match is `ctx.tags.includes()` | `364`, `926-930` (toggle), `1017/1021` (write), `186` (only matcher) | PENDING-CONFIRMATION |
| V2 | README promises `note-mover: disable`; the code only honours `AutoNoteMover` | `README.md:131`; `main.js:483` (only check); `git log -S note-mover` → README-only since 1.0.0 | FIXED r4 (doc) |
| V3 | `hasCondition` predicate ignores the canonical `when` array, so a multi-condition rule looks condition-less in classic rows; the classic tag/pattern guards use a *third* ad-hoc predicate | `1213-1216` vs `297-310` vs `1009/1033` | FIXED r3 |
| V4 | README tells users to pick "Advanced…" on the trigger dropdown and edit JSON; that control no longer exists | `README.md:44-52` vs `1046-1053` | FIXED r4 (doc) |
| V5 | Persisted shape `when` (what the rule sheet writes) is undocumented; README documents `conditions` only | `1469` (`toRule`) vs `README.md:77-89,138-140` | FIXED r4 (doc) |
| V6 | `rule_ui` is read but not in `DEFAULTS` — a hidden default | `1154-1156` vs `362-370` | PENDING-CONFIRMATION (data.json write) |
| V7 | Orphan CSS: `.anm-rule-summary` defined, never emitted | `styles.css:66-72`; grep over `main.js` → no match | FIXED r4 (deleted) |
| V8 | `OPS` offers `missing`, which the fallback loop cannot execute: with the property present it reports `unknown op missing` | `274` (`else return [false,'unknown op '+op]`) | FIXED r3 (message only, no behavior change) |

## 6. Real bugs found (probe evidence in `docs/adr/` / commit messages)

| ID | Bug | Probe | Status |
| --- | --- | --- | --- |
| B1 | Classic rows can write `tag`/`pattern` onto a rule that already carries `when`: `ruleConditions` prefers `when`, so the field the user just typed is silently ignored — two parallel shapes, one dead. | unit: rule `{folder,when:[{kind:'tag',value:'#a'}]}` + `tag:'#b'` → `ruleConditions` = `[{tag:'#a'}]` | FIXED r3 |
| B2 | A rule's unknown/extra fields (`enabled:false`, honoured by `ruleMatches`) are erased when the rule is opened and saved: `commit` deletes every own key | `1486-1487`; `ruleMatches` line 314 | FIXED r3 |
| B3 | An empty tag pill is accepted by the sheet, producing a rule that can never match (`empty tag`) with no error | `1407-1436`, `checkCondition` line 184 | FIXED r3 |
| B5 | `Clear rule` could never work: it set `folder=''` and called `commit()`, which throws `Choose a destination folder.` into an uncaught rejection — the button did nothing | probe: `new RuleEditorModal(app,p,{folder:'A'},null)` + `folder=''` + `commit()` rejects; unit test `clear() empties a rule…` | FIXED r3 |
| B6 | A hand-added field on a condition (`{kind:'tag', value, from:'v1.2'}`) was dropped when the rule was saved | unit test `a condition field this build does not know survives a save` | FIXED r3 |
| B4 | auto-mode e2e check 8 is timing-flaky (startup index race) | baseline run vs 2 reruns | DEFERRED (test-side) |
| B7 | An empty `weekday`/`month` value matched Monday/January: `''` is a prefix of every name | `node -e` probe: `weekday value ''` on 2026-11-23 (a Monday) → `[true,'']` | FIXED r6 |
| B8 | The property editor labelled every `file.*` key as a date, so the operator menu offered `before/after/weekday/month` for `file.name` (hiding `contains`) and never offered it for `file.age`/`file.size`, where nothing date-shaped can match | old `value.startsWith('file.') ? 'date' : 'text'`; `valuesFor` returns a number for `file.age` | FIXED r6 |
| B10 | `arrayMove(array, 0, -1)` — "Move up" on the first rule — moved that rule **down** one, because `splice(-1,…)` inserts before the last element | `node -e` probe: `['A','B','C']` → `['B','A','C']` | FIXED r8 |
| B9 | `PropertyEditorModal` mutated the rule's condition on every keystroke and `Cancel` did not restore it, so the sheet's Done saved an edit the user had cancelled | e2e step 8b on pre-fix code: `Edit…` → choose `type` → Cancel → redraw → row reads `type equals` | FIXED r7 |

## 7. Task pool

See `docs/TASK_POOL.md`.

## 8. Rounds

| # | Commit | Change | Closed loop |
| --- | --- | --- | --- |
| 1 | `13a5493` | node engine harness (`tests/unit`, 21 checks), `_ui` stops re-listing the engine | baseline before any edit |
| 2 | `8d33c07` | `trimSlashes`/`destinationOf`; `row.toDir`/`row.dest`; `moveNow` uses the row | 4 new checks pin display == effect |
| 3 | `ae802df` | `toPill`/`condsOf`/`blockersOf`; `pillConds`/`pillBlockers` deleted; `hasCondition`; `RULE_FIELDS`; `clear()` | differential probe 0/72 diffs; 35 checks |
| 4 | `12075af` | `tagsOf`; orphan CSS deleted; README corrected (3 lies) | 37 checks |
| 5 | `e47e444` | `scripts/check-architecture.mjs` in `npm run build` (6 checks) | each check proved to fail on a mutation |
| 6 | `fc66fd7` | `keyTypeOf`; dropdown from `FILE_PROPS`; empty weekday/month no longer matches | 39 checks |
| 7 | `29a59cb` | property editor edits a copy (`apply()`); dead `kind` plumbing deleted | 41 checks; e2e check fails 2/2 pre-fix |
| 8 | (this commit) | `arrayMove` guarded at both ends ("Move up" on the first rule moved it down) | 42 checks |

### Verification (final)

| Gate | Result |
| --- | --- |
| `npm run build` | `ok auto-note-mover-plus 1.1.3 (min app 1.4.0)` + `ok architecture (20 css classes, 59 top-level names, seams checked)` |
| `npm run test:unit` | 42 passed, 0 failed (~0.2 s) |
| `npm run test:e2e` | suggest-layering 75/75; auto-mode 10/10 |
| differential probe (old engine vs new, 24 shapes × 3 contexts) | 0 differences in `ruleMatches` and `ruleLabel` |

`main.js`: +191 / −83 (1,731 → 1,839 lines). Tests: +706 lines. No
data.json key renamed, added or removed.

### Overlap with the prior Axiomatic-Design audit (`anm-plus-ad-audit-luna.md`)

Read only after the inventory above was committed, as instructed.

Independent agreement (both found it):
- `note-mover: disable` documented, never implemented (their defect 1, my V2).
- Three rule representations + duplicated conversion code (their 4 and 11, my D2).
- `ConditionModal` vs `RuleEditorModal` write different schemas (their 5 and 12, my D4 —
  still PENDING-CONFIRMATION here).
- `file.ext` supported by the engine but absent from the editor's key list (their 14, my B8 —
  fixed in round 6, together with `file.path` and the wrong type labels).

They found, I did not (recorded, not fixed):
- The per-rule settle can come from rule A while the destination comes from rule B (their 2).
  I saw the double `firstMatch` call and called it harmless; they are right that it is a policy
  question. `docs/TASK_POOL.md` T17.
- The preview is not an atomic plan (their 3). I noted it as minor; it is a real stale-plan
  problem. T18.
- `arrayMove` is not bounds-guarded (their 10). Verified against the code: `splice(-1,0,x)`
  inserts before the last element and `splice(len,0,x)` appends, so the *array* stays sane;
  what actually happens is a no-op-looking reorder at the ends plus a full redraw. Not a
  corruption; DEFERRED (T20).

I found, they did not:
- `use_regex_to_check_for_tags` is a live setting the engine never reads (V1) — the largest
  single gap in their report, since it silently disables a documented feature.
- `hasCondition` ignoring `when`, which lets the classic inputs write a field the matcher
  ignores (V3/B1).
- `commit()` erasing `enabled:false` (B2), empty tag saved silently (B3), `Clear rule` button
  that throws (B5), `weekday`/`month` empty matching Monday/January (B7), `missing` reported as
  an unknown operator (V8), `PropertyEditorModal` Cancel that does not cancel (B9).
- Orphan CSS `.anm-rule-summary` (V7); `rule_ui` missing from `DEFAULTS` (V6, pending).
- The whole `kind` parameter chain as dead state (their 13 also noticed this; both found it,
  fixed in round 7).

The wiki page `analysis/axiomatic-design-shadowhand-trial.md` is about shadowhand (the
technique trial), not ANM+; no findings to compare.

### Honest verdict

The prompt found real things, not churn: six behavior bugs that a user could hit (two of them
silent data corruption on save, one a button that never worked, one a documented feature
disabled), plus one dead setting that the previous audit missed entirely. Two of its seven
properties did most of the work — Canonical Implementation and Deletion over Accumulation — and
one (Enforceable Architecture) is what keeps the result from decaying. Its main failure mode
here is over-reach on a 1,800-line file: "Deep Modules" has almost nothing to bite on without
splitting the file, which the plugin's no-build-step property forbids, so rounds 2–7 are all
"one canonical implementation" work. The Deletion Test did reject two candidates (merging the
two condition formatters, and the `attachSuggest` dual key path), which is the check working as
intended.