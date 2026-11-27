# Task pool — ANM+ architecture governance

Ranked by (value ÷ risk). `PENDING-CONFIRMATION` items need a product decision and are
not touched by this run.

## Open

| # | Task | Why | Risk | Status |
| --- | --- | --- | --- | --- |
| T1 | Make `use_regex_to_check_for_tags` do something, or retire it | The toggle is live in Settings (line 926) and the only tag matcher ignores it (line 186): turning it on changes nothing. README line 127 promises regex tags. | Honouring it changes matching for anyone who already turned it on — notes could start moving that did not before. Retiring it removes a visible setting. | PENDING-CONFIRMATION |
| T2 | Fold `ConditionModal` into `RuleEditorModal` | Two editors write one rule object (D4). The sheet is strictly more capable (native pills, blockers, per-rule settle, live count); the flat modal is the older shape plus two raw-JSON boxes. Removing it deletes ~124 lines and one of the two writers. | It is a user-visible dialog: classic rows' `Condition…` button would open the sheet instead. | PENDING-CONFIRMATION |
| T3 | Add `rule_ui: 'pills'` to `DEFAULTS` | `uiMode()` hardcodes the fallback; data.json only gains the key when the dropdown is touched (V6). | Writes a new key into data.json on next save (lossless, same behavior). | PENDING-CONFIRMATION |
| T4 | Delete the duplicate key path in `attachSuggest` (window capture listener vs Obsidian `Scope`) | Both handle Escape/↑/↓/Enter for the same list (D8); the capture listener runs first and stops propagation, so the scope path is unreachable while it is installed. | Escape/Enter behavior is field-hardened; needs e2e keyboard coverage before deleting. | DEFERRED — next round if budget allows |
| T5 | `OPS` / `TEXT_OPS` / `NUMBER_OPS` / `DATE_OPS` / `BOOL_OPS` → one table with a type tag | Five hand-kept lists of the same 27 op names (D6); adding an operator means editing up to five places. | Deriving the per-type views needs a type tag on every op — a schema change in the UI, no user-visible gain today. | DEFERRED (low value now) |
| T6 | `describeCond` / `pillText` → one formatter | Two renderings of a condition (D5). | They render for different surfaces (monospace-ish label vs pill text); merging would merge different concepts. | REJECTED (prompt's "merging semantically different concepts") |
| T20 | ~~arrayMove bounds~~ | **FIXED r8**: `arrayMove(0,-1)` moved the first rule down one; now guarded | — | FIXED |
| T7 | auto-mode e2e check 8 is timing-flaky | Startup index race: the assertion runs before the vault's first metadata pass settles on a loaded machine. | Test-side only; adding a settle/wait is a test fix, not architecture. | DEFERRED |

| T17 | Per-rule settle is chosen by rule A, the destination by rule B | `schedule()` picks the first match to read `settle`, then `moveNow()` re-decides after the wait. If settings change during the quiet period, the delay came from one rule and the move from another. Re-arming the timer when the matched rule changes is a behaviour change (notes could wait longer). | PENDING-CONFIRMATION |
| T18 | Preview is not an atomic plan | `plan()` builds rows, `moveNow()` re-decides on confirm, so a row can say `→ Archive` and the note land elsewhere (or be skipped) if rules changed while the dialog was open. Moving exactly what was shown weakens the collision re-check. | PENDING-CONFIRMATION |
| T19 | `ConditionModal` cannot express a rule the sheet can, and vice versa | After D4/T2. | PENDING-CONFIRMATION |

## Done

| # | Task | Round |
| --- | --- | --- |
| T8 | Node-level engine harness on the `_engine` seam (`npm run test:unit`) | 1 |
| T9 | `_ui` / `_engine` seam no longer lists the engine twice (D7) | 1 |
| T10 | One folder-path rule: `trimSlashes` + `destinationOf`, and a row carries its own destination (D1) | 2 |
| T11 | One condition-shape layer: `condsOf`/`toPill`, canonical `hasConditions` (D2, V3, B1, B2, B3, V8) | 3 |
| T12 | One tag reader `tagsOf` (D3), orphan CSS deleted (V7), docs stopped promising absent features (V2, V4, V5) | 4 |
| T13 | `scripts/check-architecture.mjs` in `npm run build` (property 7) | 5 |
| T15 | One key-type rule: `keyTypeOf`, dropdown from `FILE_PROPS`; empty weekday/month no longer matches Monday/January | 6 |
| T16 | Property editor edits a copy, `apply()` on Save only; dead `kind` parameter removed end to end | 7 |
| T21 | `arrayMove` guarded: "move up" on the first rule moved it down (splice(-1)) | 8 |