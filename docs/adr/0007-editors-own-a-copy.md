# ADR 0007 — Editors own a copy; the move path drops the event kind

Status: accepted (round 7)

## Context

Two pieces of shared mutable state survived rounds 1–6.

**1. `PropertyEditorModal` edited the rule's condition object in place.** Every keystroke
wrote to `this.cond`, which *was* the object held in `RuleEditorModal.when`. `Cancel` only
closed the dialog, so the edit stayed in the draft, and the sheet's `Done` then saved a
condition the user had backed out of. Probed with the real plugin: open rule 1
(`status equals done`) → Edit… → choose `type` → Cancel → redraw the sheet → the condition
reads `type equals`.

**2. `moveNow(file, kind, notify)` and `schedule(file, kind)` carried an event kind**
(`'created'`, `'modified'`, `'renamed'`, `'cmd'`, `'preview'`). `kind` was stored in `pending`
and passed down one level, and never read: the note is re-decided from fresh metadata when the
timer fires, so which event woke the timer never changes the outcome.

## Options

1. **Leave both.** The property editor's behaviour is a real defect (Cancel that doesn't
   cancel). The `kind` parameter is dead weight, but harmless.
2. **Copy-on-open, write-back-on-Save** for the editor; **delete `kind`** end to end.
3. **Make the whole rule sheet transactional** (deep clone the rule, commit on Done). Larger
   change: the sheet's live-count and pill rendering read the draft by design, and
   `applyRuleShape` collapses shapes at commit time.

## Decision

Option 2.

- `PropertyEditorModal` keeps `this.original` (the rule's condition) and `this.cond`
  (`{...original}`). `apply()` copies the edit back and is called only by **Save**.
  `Cancel` is `close()`, which now really changes nothing.
- `kind` deleted from `schedule`, `moveNow`, `pending` and the three call sites; the event
  handlers pass the file only.

## Consequences

- The e2e suite gained a check that fails on the old code with the exact evidence above
  (`["Folder","Conditions","type equals",…]`), and the unit suite pins the object semantics
  (`cancelling the property editor leaves the condition as it was`).
- Losing `kind` loses the *possibility* of per-event behaviour (e.g. "only file on rename").
  If that is ever wanted it is a new setting with a test, not an unused argument.
- The rule sheet itself still holds a mutable draft (that is what a form is); the difference is
  that no dialog mutates a *committed* rule any more.