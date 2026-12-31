---
id: 9969
title: "Resolve shipped Node builtins before same-named packages in project imports"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: medium
task_type: bug
area: ir
goal: npm-library-support
language_feature: modules
horizon: s
sprint: current
related: [9227, 9468, 9847]
---

# Shipped builtins in a project with an installed polyfill

The standalone package entry for Axios 1.16.1 imports `EventEmitter` from `events`.
With the catalog's pnpm dependency tree, the project resolver links that import to
`events@3.3.0` on disk. Its CommonJS facade has only `default` and `once`. The same
graph already uses Node's own `events` through a `require` edge. The two paths must
agree on the identity and exports of this builtin.

## Implementation Plan

- Reserve exact names of available Node builtins in the IR project loader before
  package lookup, leaving the edge for the compiler's existing Node module pass.
- Keep web package replacements, package subpaths, relative files and non-builtin names
  on the existing path. Leave CommonJS named-export inference and IR link errors intact.
- Test the graph in a fixture with installed namesakes. Compile and validate the
  unmodified pinned Axios package via the npm compatibility catalog harness.

## Validation

On 2026-12-27 with Node 25.9.0, main at `eb07acfabd11e` and the same pnpm tree,
`node --import tsx tests/dogfood/npm-compat-catalog-harness.mjs --package axios --json`
failed after 30,465 ms. The adapter's `EventEmitter` import had no binding.
The fixture in `tests/issue-9969-node-builtin-precedence.test.ts` reproduced the
wrong target on main. With this fix, all four tests pass, including the mixed
import and require, sibling files, package subpaths and browser replacement.
Three existing module-linking controls from #9227 also pass.

With the same command after the change, Axios 1.16.1 compiled in 510,127 ms
under memory pressure. The 24,913,848-byte Wasm module passed validation.
Four warnings remain. One is for dynamic `Function(…)` in `function-bind`,
two are for `http2` and one is for `https` in the HTTP adapter. Each of these
paths can throw when reached. This checks only compilation and validation.
The package entry harness runs no runtime differential workload.
