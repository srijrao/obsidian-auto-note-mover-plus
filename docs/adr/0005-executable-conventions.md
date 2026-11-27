# ADR 0005 — Make the conventions executable

Status: accepted (round 5)

## Context

Rounds 2–4 removed duplicated paths, duplicate condition mappers, a duplicate tag reader,
dead CSS and three false doc claims. None of that is self-sustaining: the plugin is one
1,780-line file with no type system and no lint, and the next edit can reintroduce any of it
without a red test — the e2e suite only sees the UI, and a duplicated helper is invisible
to it.

## Options

1. **ESLint + a config.** A new dependency, a config file, and rules that approximate
   ("no-restricted-syntax" over regexes) what a 40-line script can state exactly. The repo's
   stated property is "no build step, no dependencies"; test-time dependencies are allowed but
   not free.
2. **A node script of exact checks**, run by `npm run build`. States each convention directly,
   costs nothing to install, and its failures name the convention.
3. **TypeScript / JSDoc + `tsc --checkJs`.** Real enforcement of shapes, but it rewrites the
   release artifact and the dev loop; out of scope for a governance pass.

## Decision

Option 2: `scripts/check-architecture.mjs`, six checks, each traceable to a specific mess that
was found and deleted:

| # | Check | Prevents |
| --- | --- | --- |
| 1 | `getAllTags(` appears once | a second tag reader (D3) |
| 2 | the outer-slash regex appears once | a second folder normalization (D1) |
| 3 | every `.anm-*` class in `styles.css` is emitted | orphan CSS (V7) |
| 4 | no top-level name is declared twice | a silent shadowing redeclare |
| 5 | every `_ui`/`_engine` seam export is declared | a rename that forgets the test seam |
| 6 | the README does not mention `note-mover:` or `Advanced…` | re-documenting removed features (V2, V4) |

Each check was verified to fail on a deliberate mutation before being wired in (five mutations:
second `getAllTags`, second slash regex, orphan class, renamed seam export, README lie,
duplicate declaration), and the script is green on the tree.

## Consequences

- `npm run build` = syntax check + release consistency + architecture. Three gates, all under a
  second, none needing Obsidian.
- The checks are text-level, so they can be fooled by a determined writer (e.g. a helper that
  normalizes slashes with a different regex). They are a tripwire for accidental regression,
  not a proof; the unit tests are what prove behavior.
- Adding a genuinely new convention means adding a check here in the same change — this ADR is
  the place that expectation is recorded.