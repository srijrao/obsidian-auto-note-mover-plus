# ADR 0001 — A node-level test seam for the rule engine

Status: accepted (round 1)

## Context

`main.js` is one CommonJS file that `require`s `obsidian` at module scope. The only
behavioral net was `tests/e2e/`, which boots a real Obsidian under Xvfb over CDP: correct
but ~90 s per suite, and it cannot show *why* a rule matched — only what the UI did.

Every refactor below touches rule evaluation and path computation. Doing that against an
e2e-only net means either very slow feedback or blind edits.

## Options

1. **Bundler + module split.** Extract the engine into `engine.js` with an import graph.
   Real modularity, but the plugin's whole distributable is "copy main.js into the vault";
   a build step rewrites the release process and the repo's stated no-build-step property.
2. **Keep one file, add a node loader that stubs `obsidian`.** ~40 lines in `tests/lib/`.
   The engine already exports itself as `_engine` for tests.
3. **Do nothing; rely on e2e.** Every round costs minutes and proves nothing about the
   engine's internals.

## Decision

Option 2. `tests/lib/load-plugin.cjs` intercepts the single `require('obsidian')` request
with `tests/lib/obsidian-stub.cjs`; `tests/lib/fake-app.cjs` gives the plugin a recording
vault. `npm run test:unit` = `node --test tests/unit` (node's built-in runner, no
dependencies). `npm test` runs unit then e2e.

## Consequences

- The pure engine and the decide/move paths get a ~150 ms net; the UI keeps the real-Obsidian
  suite.
- The stub is a second implementation of `getAllTags`/`normalizePath`. It is confined to
  tests, and both follow Obsidian's documented behavior; a divergence would show up as an
  e2e failure, not a silent pass.
- No change to the shipped artifact: still one `main.js`, no build step.