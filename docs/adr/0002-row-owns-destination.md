# ADR 0002 — A row owns its destination; one folder spelling

Status: accepted (round 2)

## Context

"Where does this note go" was computed twice, from the same inputs, in two shapes:

```
decide():  target = String(rule.folder||'').replace(/^\/+|\/+$/g,'')
           dest   = (target ? target + '/' : '') + file.name
           row.to = target || '(root)'                     ← display string
moveNow(): target = row.to === '(root)' ? '' : row.to       ← parse the display back
           renameFile(file, normalizePath((target ? target+'/' : '') + file.name))
```

The mover did not use the decision; it *re-derived* the path from the decision's display
string, including a sentinel (`'(root)'`) that only existed for the UI. Excluded folders
normalized folders a third way, with the same regex copy-pasted.

Consequences of the duplication, real not hypothetical: a future rule folder form (a
placeholder, a nested creation, trimming elsewhere) has to be taught to `decide`, to
`moveNow`, and to `isExcluded` — three places for one business concept (property 5), and until
all three agree the preview says one thing and the move does another.

## Options

1. **Keep the display string, add a parser.** One helper `parseRowTo(row)`; the mover still
   parses presentation. Deletion test: delete the parser and the join comes back in two
   places → complexity does not disappear, it moves to the caller. Rejected.
2. **Row carries `toDir` (path) and `dest` (full path); `to` stays display-only.** The mover
   uses the row. One normalization function (`trimSlashes`) + one join (`destinationOf`).
3. **Drop `to` and let the UI format `toDir`.** Forces every renderer (preview, notice) to
   re-invent the `(root)` label. That merges a display rule into each caller — the opposite of
   deep.

## Decision

Option 2. `trimSlashes` is the only place outer slashes are removed; `destinationOf` the only
place a name is joined to a folder. `decide` returns `row = {note, from, to, toDir, dest,
rule, file}`; `moveNow` uses `row.toDir` to create the folder and `row.dest` to rename.

## Consequences

- Excluded folders, rule folders, collisions, folder creation and the rename all agree by
  construction. The unit test `the folder a row shows is the folder the note is actually moved
  into` pins the invariant over four spellings, including the root destination.
- `row.to` remains the human label; no renderer changed.
- Deleted: 3 copies of `replace(/^\/+|\/+$/g,'')` and 2 copies of the `dir ? dir+'/' : ''` join.