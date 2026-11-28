# Changelog

## 1.2.2 — "Use regular expressions to check for tags" works

- **The tag-regex setting is honoured.** It was stored and shown in Settings but the engine
  always compared tags exactly. With it on, a tag value is a regular expression tested against
  each of the note's tags (`#` included, unanchored) — Auto Note Mover's original semantics —
  for every tag condition, in moves, Preview and match counts alike. An invalid regex is a
  reported non-match, never an error. With it off (the default), nothing changes.

## 1.2.1 — architecture pass, save no longer drops settings

Merged from an isolated architecture-entropy run (branch `goal/architecture-governance`,
rounds 1–8) onto 1.2.0; where both fixed the same thing, 1.2.0's product answers stand
(`note-mover: disable` honoured; `file.age` duration operators match).

- **Saving a rule no longer erases `enabled: false`.** The rule editor's commit deleted every
  key it did not know before writing back, so a disabled rule silently re-enabled on save.
- **"Clear rule" works.** It cleared the folder and then refused to save
  ("Choose a destination folder.") as an unhandled rejection.
- **Classic rows no longer write a field the matcher ignores** (a flat `tag` on a rule that
  already has `when`).
- **Empty `weekday` / `month` values no longer match Monday / January** (`''` is a prefix of
  every name); they report "needs a valid value".
- **`missing` on an existing property** reports `false`, not `unknown op missing`; an empty tag
  pill can no longer be saved as a rule that never matches.
- **Property editor edits a copy** — only Save writes it back; Cancel changes nothing. Replaces
  1.2.0's restore-on-cancel snapshot (same behaviour, one mechanism).
- **One implementation per job:** the preview row carries its destination (`toDir`, `dest`) so
  the move cannot re-derive a different path from the display string; one condition-shape
  layer (`whenOf`/`toPill`, `condsOf`/`blockersOf`) replaces three mappers plus a fourth
  predicate; one tag reader; one key-type rule reading `FILE_PROP_TYPE`; `_ui`/`_engine`
  double export removed; orphan CSS removed.
- **Executable conventions:** `scripts/check-architecture.mjs` runs in `npm run build` (one tag
  reader, one folder normaliser, no orphan CSS, no duplicate top-level names, seams exported,
  README promises nothing the code lacks). Each check was shown to fail on a deliberate
  mutation.
- **Tests:** `npm run test:unit` = plain-node engine/decide/move suite (`tests/unit`, obsidian
  stubbed) + 1.2.0's `tests/engine.test.mjs`; real-Obsidian suite gains a cancel-transaction
  check.
- Still open at release (fixed in 1.2.2): the `use_regex_to_check_for_tags` setting was stored
  and shown but the engine never read it (tags always matched exactly).

## 1.2.0 — both exemption keys, file.age durations, rule-reorder guard

- **Both frontmatter exemption keys now work.** The README documented `note-mover: disable`
  alongside `AutoNoteMover: disable`, but only the latter was checked — a note exempted with
  the documented key still moved. `isExcluded` honors both.
- **`file.age` with duration operators now matches.** `file.age older_than 14d` (and
  `newer_than` / `within`) silently never matched: the engine returns age as a number of
  days, but the duration path only accepted date instants. Days are now compared to days,
  gated to `file.age` so a bare frontmatter number keeps its old (false) answer instead of
  being silently reinterpreted. `gt`/`lt`/`between` on `file.age` already worked and are
  unchanged.
- **"Move up" on the first rule no longer demotes it.** `arrayMove` clamps to the valid
  range: up-on-first and down-on-last are no-ops instead of corrupting rule order — and
  with it, filing precedence.
- **Property editor Cancel restores the condition.** The editor mutated the rule's working
  condition on every keystroke; Cancel left the half-edited values behind (a later Done
  committed them). Cancel now restores the snapshot taken at modal open.
- **Property editor offers every file pseudo-property** (`file.path`, `file.ext` were
  missing though the engine supports them), and the operator dropdown follows each
  pseudo-property's value type (`file.size` is a number, not a date). Both derive from one
  `FILE_PROPS` / `FILE_PROP_TYPE` table instead of a hand-kept list.
- Dead code removed: the unused `kind` parameter chain (`onEvent` → `schedule` → `moveNow`,
  plus the `pending` map entry) and the unused `file` field on preview rows.
- **Design doc:** `DESIGN.md` added — rule model (three stored shapes, one normalizer),
  semantics invariants, architecture layering, operator taxonomy, test gates, and known
  limitations. Written after the 2026-11-26 Axiomatic Design audit; it is the ground truth
  that audit was missing.
- **Test:** new headless `tests/engine.test.mjs` (operator × property matrix through the
  `_engine` seam — file.age durations, instant regression, frontmatter-number
  non-reinterpretation — plus `arrayMove` bounds, settle parsing, shape collapse); the
  real-Obsidian suite gains both exemption keys.

## 1.1.3 — Automatic mode moves notes again

- **Automatic mode waited about 33 minutes instead of 2 seconds.** The settle delay is in
  milliseconds, but it was read through the date-condition duration parser, which treats a
  bare number as seconds: `2000` became 2,000 s. Every edit restarted that clock, so a note
  being worked on never moved, and on a phone the app was closed long before it fired. The
  delay is now read as milliseconds (`3s` / `1min` still work); a blank per-rule delay
  inherits the global one.
- Changing the trigger in Settings now updates the `[A]`/`[M]` status-bar indicator at once.
- **Test:** `tests/e2e/auto-mode.e2e.mjs` drives a real Obsidian in Automatic mode — create,
  edit, typing in the editor, a change written to disk, rename, and Manual staying put;
  10 checks, 7 fail on 1.1.2.
## 1.1.2 — changing a setting no longer jumps to the top

- Every change (a toggle, move up/down, delete, adding a rule or excluded folder) redraws the
  settings pane, and emptying it reset the scroll to the top. The redraw now keeps the pane's
  scroll position; the rule and property dialogs keep theirs the same way.
- **Test:** the real-Obsidian suite now scrolls down and makes those changes with real clicks
  in both Settings layouts — 71 checks; the 12 scroll checks all fail on 1.1.1 (offset → 0).
## 1.1.1 — folder list in the right window, one thing per press

- **The folder/tag list now opens in the same window as its field.** With Settings in its
  own window (`settingsPopoutWindow`, on in this vault), the list was drawn on the *main*
  window's page — behind Settings, out of reach — so a folder could not be chosen. It now
  mounts inside the dialog it serves and is the topmost element there.
- **One press, one thing.** Opening a rule no longer pops the folder list open by itself
  (it opened on focus, and Obsidian focuses a new dialog's first field); it opens on a click,
  typing, or ↓. Picking an item happens on `click`, so the click no longer falls through and
  presses the button beneath the list. Only one list is open at a time, and none is left
  behind after a dialog re-renders or closes (the old code pre-created a hidden list per
  field per render, which piled up on the main page).
- **Escape closes only the list**, not the dialog behind it, via an Obsidian key scope;
  ↑/↓/Enter pick from the list.
- **Property editor:** choosing a key or a seen value no longer throws (`render` was
  missing), so the operator list now follows the chosen key as intended.
- **Test:** `npm test` runs `tests/e2e/suggest-layering.e2e.mjs` against a real Obsidian
  under Xvfb, in both Settings layouts — 55 checks; 10 fail on 1.1.0.
## 1.1.0 — rules as pills, properties from the vault

- **Rule layout switch** (Settings → Rule layout): *Pills* or *Classic rows*. Classic is
  upstream's three inputs untouched; pills is the new view.
- **A rule reads as a sentence**: `→ folder` then condition pills joined by `∧` (all) or
  `∨` (any), then `unless` blockers. Tap any pill or the folder to edit the rule; the row
  keeps upstream's move-up / move-down / delete buttons.
- **Rule sheet**: folder with autocomplete, all/any, the condition list with per-condition
  type (tag, title by regex, property), an `unless` blocker list, a per-rule settle, and a
  live count — "N notes in the vault match this rule" — computed against the vault as you
  edit.
- **Property editor**: keys come from the vault's own frontmatter (most-used first, with a
  note count), operators are filtered by the key's value type (dates get before/after/on/
  older_than, numbers get gt/lt/between, booleans get equals), values are offered from the
  values actually seen for that key, and the same live match count is shown.
- **Storage stays compatible**: a rule with one condition and no blockers is still written
  in the original flat shape (`tag` / `pattern` / `property`+`op`+`value`), so existing rules
  and older copies read it unchanged; the list shape (`when`, `match`, `block`) is written
  only when a rule needs more than one condition or a blocker.
## 1.0.3 — no more stray [] boxes in the condition editor

- The two advanced JSON boxes (Conditions, Blockers) were always rendered and pre-filled
  with `[]`, so the dialog ended in a pair of empty boxes — on mobile that reads as two
  bare `[]` under the form. They now sit behind an **Advanced** toggle, closed unless the
  rule already has advanced conditions or blockers.
- Textareas are width-constrained and single-column, so they lay out the same on a phone.
## 1.0.2 — rule rows flow like upstream again

- Adding the `Condition…` button made each rule row four buttons wide, pushing the three
  inputs past the settings pane width so they stacked into a column. Rows now share the
  line: the inputs get a flex share with a 7rem floor and the buttons stay fixed, so they
  wrap the way they did in the original instead of forming a column.
- Stylesheet is scoped to `.anm-settings`, the class the settings tab now carries, so no
  other plugin's rows are affected.
## 1.0.1 — settings match upstream Auto Note Mover

- The settings tab now follows the original layout exactly: same heading, same
  introduction, same section order (Trigger → regex tags → Add new rule → rules →
  regex excluded folders → Add Excluded Folder → Status Bar Trigger Indicator), same
  wording and the same level of explanation, including upstream's numbered rule guide
  and its notices about attachments and `AutoNoteMover: disable`.
- Rule rows are upstream's again: **Folder** and **Tag** inputs with folder/tag
  autocomplete, plus **Title by regex**, three icon buttons for move up / move down /
  delete, and the hidden label column (`infoEl`) that keeps a row reading as three inputs.
  Tag and title stay mutually exclusive with upstream's "You can set either the tag or
  the title." notice and its duplicate-tag/duplicate-pattern warnings.
- Consolidated to `AnmSettingTab` (the old duplicate tab and JSON-only editor are gone).
- The additions, in the same voice and place: a **Settle delay** setting right after
  Trigger; a fourth icon button per rule opening **Condition…** (property, operator,
  value, per-rule settle, and optional advanced conditions/blockers) instead of raw JSON;
  a **Preview moves** button next to "+" on Add new rule. Rows that use a condition keep
  their label so the condition is visible at a glance.
## 1.0.0 — first public release

Fork of [Auto Note Mover](https://github.com/farux/obsidian-auto-note-mover) v1.2.0 (MIT).

**Kept from upstream**

- Ordered rules, first match wins.
- Tag trigger with exact tag equality; filename trigger as a regex on the basename.
- Excluded folders compared against the note's current parent folder.
- `AutoNoteMover: disable` frontmatter escape hatch.
- Automatic / Manual trigger with the `[A]` / `[M]` status bar indicator.
- "Move the note" command.

**Added**

- **Property trigger**: compare a frontmatter value with `equals`, `contains`,
  `starts_with`, `ends_with`, `regex`, `gt`, `gte`, `lt`, `lte`, `between`, `in`, `not_in`,
  `exists`, `missing`, `empty`, `not_empty`.
- **Dates**: `before`, `after`, `on`, `within`, `older_than`, `newer_than`, `weekday`,
  `month`, with relative operands (`today`, `-30d`, `start_of_month`) and timezone-aware
  parsing of ISO dates.
- **Settle delay** (2000 ms default, per-rule override): a note is filed only after it has
  been quiet that long, so a half-typed tag never files it.
- **Advanced rules**: `conditions` (all/any), `block` vetoes, per-rule `settle`.
- **Preview moves**: every planned move listed with a checkbox; nothing moves unconfirmed.
- Destination folders are created when missing instead of failing.
- File pseudo-properties: `file.mtime`, `file.ctime`, `file.age`, `file.size`, `file.name`,
  `file.folder`, `file.path`, `file.ext`.
