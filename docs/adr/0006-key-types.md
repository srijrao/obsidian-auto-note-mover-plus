# ADR 0006 — One key-type rule for the operator menu

Status: accepted (round 6)

## Context

Two things were decided in two places:

1. **Which keys the property editor offers.** The dropdown listed six `file.*` names by hand
   (`file.mtime`, `ctime`, `age`, `size`, `name`, `folder`) while the engine accepts eight
   (`FILE_PROPS` adds `path`, `ext`). A second hand-kept list of the same concept.
2. **What type a key is**, which decides which operators the menu offers. The editor said
   `value.startsWith('file.') ? 'date' : 'text'`, so:
   - `file.name`, `file.folder`, `file.path`, `file.ext` were treated as dates: the menu
     offered `before`/`after`/`weekday`/`month` (meaningless on a string) and hid
     `contains`/`starts_with`/`ends_with`, which the matcher evaluates correctly.
   - `file.age` and `file.size` were treated as dates: `older_than`/`within` were offered, but
     the matcher reads them as plain numbers (`parseDateMs` rejects bare numbers by design),
     so those operators could never match. A rule built with them was silently dead.

## Options

1. **Teach the duration operators to accept a day count.** `file.age older_than 14d` becomes
   true for a note 20 days old. Changes matching for data that exists today (a dead rule
   starts filing notes), and needs a semantic decision about what "older than 14d" means for
   a number. Not this round: `PENDING-CONFIRMATION` (task pool T14).
2. **One `keyTypeOf(key, keys)` and derive the menu from the engine's own sets.** No matching
   change; the menu stops offering what cannot work and starts offering what can.
3. **Drop the type filter and list all operators.** Fewer decisions, worse guidance.

## Decision

Option 2. `keyTypeOf` is the only place a key's type is decided (`file.age`/`size` → number,
`file.mtime`/`ctime` → date, everything else text, inferred from the vault for real frontmatter
keys). The dropdown iterates `FILE_PROPS` itself.

## Consequences

- `file.path` and `file.ext` are now choosable; they already worked in the engine.
- A name condition can be written with `contains`, which is what a user means by "title
  contains X" — and it is the operator the matcher actually implements for strings.
- Rules already saved with `file.age older_than …` are unchanged (still dead); fixing them is a
  matching change and stays in the task pool, not hidden in a UI pass.
- Fixed alongside, same class of silent wrong answer: an empty `weekday`/`month` value used to
  match Monday/January, because `''` is a prefix of every name. Both now report
  "needs a valid value".