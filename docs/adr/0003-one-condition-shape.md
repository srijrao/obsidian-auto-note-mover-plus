# ADR 0003 — One condition shape layer

Status: accepted (round 3)

## Context

A condition existed in two representations (flat `{tag}`/`{pattern}`/`{property,op,value}`
vs pill `{kind,…}`) and five *code paths* mapped between them, each with its own idea of
which shapes are legal:

| where | what it did | bug |
| --- | --- | --- |
| `ruleConditions` | rule → flat, trying `when`, `conditions`, flat | canonical, but nothing else used it |
| `whenOf` | one condition → flat | — |
| `pillConds` | rule → pill, re-implementing the `when`/`conditions`/flat fallback chain | second copy of the same chain |
| `pillBlockers` | `block` → pill | byte-identical body to `pillConds` |
| `hasCondition` | "does the flat inputs' editor apply?" | ignored `when` **and** `block` used a fourth ad-hoc predicate at the two call sites |

Downstream of that: `ruleLabel`/`describeCond` read flat shapes while `pillText` read pills,
so two condition formatters existed, and the classic tag/pattern inputs guarded against
"this rule has a condition" using a predicate that did not match what the matcher reads.

## Options

1. **Canonicalize on load** (rewrite every rule into one shape in `loadSettings`). Cleanest
   internal model, but it rewrites data.json on next save — a settings-schema change for an
   installed plugin with live rules. Rejected without user sign-off.
2. **One bidirectional mapper pair + two thin readers**, all shapes still readable.
   `whenOf` (pill→flat, what the matcher reads) and `toPill` (flat→pill, what the editors and
   labels read) become the only transforms; `condsOf`/`blockersOf` are the only readers of a
   rule's lists.
3. **Delete the flat representation and migrate.** Turns every stored v1.2.0 rule through a
   data migration on first load. Largest blast radius, needs a product decision.

## Decision

Option 2, with `ruleConditions` kept as the matcher-side reader (it is the documented
compatibility surface) and `condsOf`/`blockersOf` derived from it. `pillConds`/`pillBlockers`
were deleted: after the mapper existed they were aliases, so the Deletion Test says delete
rather than keep a second name.

`toPill` copies unknown fields on a pill-shaped condition (`{...cond}`) instead of rebuilding
it, and `condsOf` maps an existing `when`/`conditions` list directly rather than flattening it
through `whenOf` first — otherwise a field this build does not know about would be silently
dropped on the next save.

`hasCondition` now means "the flat tag/pattern inputs cannot express this rule": a property or
a condition *list*. A flat tag plus blockers stays editable in the classic rows (the matcher
honours `tag` + `block`), and the rule *label* site checks blockers separately.

## Consequences

- One fallback chain (`ruleConditions`) and one pill mapper (`toPill`); 3 duplicated mappers
  deleted; 2 throwaway wrappers deleted.
- Differential probe (24 stored rule shapes × 3 contexts = 72 pairs, old engine vs new):
  **0 differences** in `ruleMatches` and in `ruleLabel`.
- Editor round-trip probe (same 24 rules through the old and the new sheet): 3 differences,
  all intended — `enabled:false` now survives, and an implicit `op` is written out as
  `equals` (the matcher already treated it that way).
- `checkCondition` answers `missing` for a present property instead of falling into the
  operator loop and reporting `unknown op missing`.
- `RuleEditorModal.commit` replaces only `RULE_FIELDS`; `Clear rule` has its own path
  (`clear()`), because it used to run `commit()` with an empty folder and throw into nothing.