# Auto Note Mover Plus — design document

*Written 2026-11-27 (v1.2.0). Recovered from the README, `main.js`, and the test suite, then
corrected against a blind Axiomatic Design audit run 2026-11-26 (recorded in the wiki:
`analysis/axiomatic-design-shadowhand-trial.md`, § ANM+ replication). It records the design
**as built**, including the audit's fixes.*

## Pitch

Move notes into folders by ordered rules — tag, filename regex, or frontmatter property
conditions — after a quiet period, with a whole-vault preview before anything moves. A fork
of faru's Auto Note Mover v1.2.0; the original semantics are preserved exactly, because the
vault is already filed by them.

## Rule model — three stored shapes, one semantics

A rule is `{folder, ...trigger}`. The trigger exists in three stored shapes:

- **Flat (legacy)** — `tag` | `pattern` | `property`+`op`+`value`. Upstream v1.2.0 shape; a
  single-condition rule is *saved* this way so old copies and upstream read it unchanged.
- **Advanced JSON** — `conditions` + `block` arrays (multi-condition all/any, veto blockers),
  `match`, `settle`.
- **Pills** — `when` list of `{kind: tag|pattern|prop, ...}`; the RuleEditorModal's working
  shape.

One reader: `ruleConditions()` normalizes all three (precedence `when` → `conditions` → flat
fields). `whenOf()` converts pill→flat; `applyRuleShape()` collapses a one-condition,
no-blocker, all-match rule back to flat on save; `pillConds()`/`pillBlockers()`/`pillText()`
render. *Known duplication (audit): the pill↔flat conversion exists in several places — a new
condition kind must touch all of them.*

Exclusivity: a rule is one trigger source — tag XOR pattern XOR property. Enforced in the
classic rows UI (Notices), in ConditionModal (saving a condition deletes tag/pattern), and by
engine precedence (first non-empty shape wins). Three enforcement points are the price of
backcompat.

## Semantics (invariants)

1. **First match wins.** Array order is precedence — narrow rules above broad.
2. **Settle delay.** A note is filed only after it has been quiet that long. Global
   `settle_ms` is **milliseconds** (v1.1.3 fix: a bare number must never route through the
   duration parser, which reads numbers as seconds). Per-rule `settle` overrides.
   `settleWaitMs()` is the single reader.
3. **Exclusions** — checked before any rule, in `isExcluded`: `excluded_folder` against the
   note's **current parent** (exact, or regex when `use_regex_to_check_for_excluded_folder`);
   frontmatter `AutoNoteMover: disable` **or `note-mover: disable`** — both honored (v1.2.0
   fix; the README always claimed both).
4. **Never overwrite.** Destination name collision → skip and report. Missing destination
   folder → create it.
5. **Automatic mode is event-only** (create / metadataCache changed / rename). No startup
   sweep — pre-existing matching notes stay put (pinned by the `already.md` e2e check); use
   *Preview moves* for those. A rename that keeps the basename is a move, not a rename —
   ignored. Manual mode files only on command.
6. **Fresh decision at fire time** (deliberate). `schedule()` looks up the first match only
   to pick the settle delay; the timer re-decides via `moveNow → decide`. Likewise Preview
   plans with `decide()` but re-decides each row at confirm. A stale plan must never move a
   note.
7. **`file.age` is a duration (days), not an instant.** Duration operators
   (`older_than`/`newer_than`/`within`) compare days to days; instant properties
   (`file.mtime`, `file.ctime`, frontmatter dates) compare instants. The days-comparison is
   gated to `file.age` so a bare frontmatter number is never silently reinterpreted (v1.2.0
   fix).

## Architecture (layering)

- **Engine** (pure, top of file) — date/duration parsing, value comparison, condition
  evaluation, rule matching, shape adapters. No Obsidian API, no `this`.
- **Plugin** — events, settle scheduler + pending map, `context()` / `isExcluded()` /
  `decide()` / `moveNow()`, `plan()` / `preview()`, `countMatches()`, settings persistence.
- **UI** — settings tab (classic rows + pills), RuleEditorModal, PropertyEditorModal,
  ConditionModal, PreviewModal, `attachSuggest` (dependency-free suggestion list).
- **Test seams** — `AutoNoteMoverPlugin._engine` and `._ui` export the pure layer and the UI
  helpers for headless tests.

## Operators

The engine classifies by *behavior*: `DURATION_OPS` (within/older_than/newer_than),
`ORDERING_OPS` (gt/gte/lt/lte/between), everything else per-branch in `checkCondition`. The
editor classifies by *value type* for dropdown filtering: `TEXT_OPS` / `NUMBER_OPS` /
`DATE_OPS` / `BOOL_OPS`. *Known duplication (audit): two taxonomies must stay in sync when an
operator is added.* File pseudo-properties derive from one table each — `FILE_PROPS`
(engine) and `FILE_PROP_TYPE` (editor) — so the editor cannot drift from the engine again.

## File pseudo-properties

| Property | Value | Notes |
|---|---|---|
| `file.mtime` / `file.ctime` | Date instant | duration ops compare instants |
| `file.age` | number (days) | duration ops compare days-to-days (invariant 7) |
| `file.size` | number | |
| `file.name` / `file.folder` / `file.path` / `file.ext` | text | `file.ext` is always `md` |

## Preview

`plan()` snapshots decisions for the whole vault; the modal lists rows with checkboxes;
confirm re-fetches each file and re-decides (invariant 6). Skip reasons are counted and
shown. Rows carry `{note, from, to, rule}` — nothing else.

## Compatibility

Drop-in for an existing Auto Note Mover setup: same data.json keys (`folder_tag_pattern`,
`excluded_folder`, `trigger_auto_manual`, `statusBar_trigger_indicator`,
`use_regex_to_check_for_tags`, `use_regex_to_check_for_excluded_folder`), same tag/pattern
semantics (tag = exact equality, or a regex over each tag when `use_regex_to_check_for_tags` — honored since 1.2.2; pattern = regex on basename). New fields (`property`,
`conditions`, `block`, `settle`, `match`, `rule_ui`) are extensions; single-condition rules
collapse back to flat on save.

## Test gates

- `npm run build` — `node --check main.js` + release consistency (manifest = package.json =
  versions.json).
- `tests/engine.test.mjs` — headless: operator × property matrix through `_engine`
  (file.age durations, instant regression, frontmatter-number non-reinterpretation),
  `arrayMove` bounds, settle parsing, shape collapse.
- `tests/e2e/auto-mode.e2e.mjs` — real Obsidian under Xvfb: create/edit/typing/disk/rename
  moves, Manual stays put, both exemption keys, no startup sweep, settle-is-ms.
- `tests/e2e/suggest-layering.e2e.mjs` — real clicks: the suggestion list lives in the
  field's own window, topmost, opens only on click/typing/↓, one at a time, cleaned up on
  re-render; scroll preserved across redraws.

## Known limitations (documented, not bugs)

- `countMatches()` scans the whole vault and runs per editor keystroke (rule-sheet match
  count, property-editor count). No debounce. Fine at this vault's scale; revisit around
  ~10k notes.
- Two rule editors (classic ConditionModal path vs pills RuleEditorModal) write different
  stored shapes; both supported — the engine reads all three.
- `activeSuggest` is a module-global singleton: one suggestion list on screen across
  windows, by design. The e2e suite pins the behavior.
- The status-bar indicator is created at load; toggling the setting needs a restart (the
  settings text says so).

## Decisions register

| # | Decision |
|---|---|
| D1 | First match wins; array order is precedence |
| D2 | Settle in ms; per-rule override; `settleWaitMs` is the single reader |
| D3 | Exclusions before rules; both `AutoNoteMover` and `note-mover` keys honored (v1.2.0) |
| D4 | Never overwrite; skip-and-report collisions; create destination folders |
| D5 | Automatic = event-only; no startup sweep; basename-keeping rename ignored |
| D6 | Re-decide at fire time and at preview confirm — a fresh decision beats a stale plan |
| D7 | `file.age` is days; duration ops compare days-to-days, gated to `file.age` (v1.2.0) |
| D8 | Three stored rule shapes, one normalizer (`ruleConditions`); single-condition rules collapse to flat on save |
| D9 | Suggestion lists: one at a time, in the field's own window, open on click/typing/↓ only |
| D10 | Redraws keep scroll (`keepScroll`) and close suggests (`closeSuggest`) |
| D11 | Dependency-free suggest (no @popperjs/core) |
| D12 | Headless seams `_engine`/`_ui`; real-Obsidian e2e for everything DOM |
| D13 | Move up/down clamps to the valid range (v1.2.0: up-on-first was demoting the top rule) |
| D14 | Editor transactions: the property editor edits a copy and only Save writes it back; Cancel changes nothing (v1.2.1, replaces v1.2.0's restore-snapshot) |
| D15 | Dead `kind` parameter chain and unused preview-row `file` field removed (v1.2.0) |
