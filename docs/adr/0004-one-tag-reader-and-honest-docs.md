# ADR 0004 — One tag reader; docs are part of the contract

Status: accepted (round 4)

## Context

Tags were read twice, by copy-pasted code:

```
context(file):  try { tags = obsidian.getAllTags(cache) || [] } catch { tags = Object.keys(cache.tags||{}) }
vaultTags(app): try { tags = obsidian.getAllTags(cache) || [] } catch { tags = Object.keys((cache&&cache.tags)||{}) }
```

One feeds the matcher (`checkCondition` compares `ctx.tags.includes('#x')`); the other feeds
the settings suggestion list. They are the same question about the same note, so a divergence
means the list offers a tag a rule cannot match, or misses one it can.

Separately, the README carried three claims the code does not implement:

- `note-mover: disable` is honoured (only `AutoNoteMover` is; `git log -S note-mover` shows the
  string has only ever existed in the README, since 1.0.0);
- "choose **Advanced…** on the trigger dropdown" (that control was replaced by the rule sheet
  in 1.1.0);
- the multi-condition example uses `conditions` only, while the rule sheet writes `when` —
  the field users actually get was undocumented.

## Decision

`tagsOf(cache)` is the one reader (null-safe: no cache is no tags, not a throw), used by
`context()` and by `vaultTags()`. The fallback stays inside it.

The three README claims are corrected to what the code does, including documenting `when` and
noting `conditions` is the same field under its older name. A doc lie is not cosmetic here: the
compatibility section is the contract an upgrading user reads before trusting the plugin with
their filing rules.

## Consequences

- A rule built from a suggested tag provably matches that note: unit test `a rule written from
  a suggested tag matches that note` iterates the suggestion list and asserts every tag matches.
- `npm run build` now fails if the README mentions `note-mover:` or `Advanced…` again
  (`scripts/check-architecture.mjs`, check 6).
- `.anm-rule-summary` (styled, never emitted) deleted from `styles.css`; the build fails if any
  `.anm-*` rule in the stylesheet is not emitted by `main.js`.
- Left alone, deliberately: the `use_regex_to_check_for_tags` setting is documented and rendered
  but ignored by the matcher. Fixing it changes which notes move for existing users, so it is
  `PENDING-CONFIRMATION`, not a drive-by edit — see `docs/TASK_POOL.md` T1.