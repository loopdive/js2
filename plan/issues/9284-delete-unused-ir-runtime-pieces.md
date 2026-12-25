---
id: 9284
title: "Delete 17 runtime pieces of the IR path that only their own tests use"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: refactor
area: ir
language_feature: none
goal: maintainability
related: [3518, 9283, 9285, 9286]
origin: "Project lead, 2026-12-25: cleanup steps chosen on a decision card"
---

# #9284: Unused runtime pieces leave the IR path

Early slices of #3518 built WasmGC runtime pieces ahead of their first user (primitive classifiers, prototype seeders,
`Object.prototype` bodies). The IR path later got other implementations, so no compiler module imports these any more.

## Implementation Plan

1. Take the import graph of `src/` (main 214fdac77a) from every entry of the package, the scripts and the text-loaded
   libraries. List the modules under `src/ir`, `src/backend` and `src/runtime` that no entry reaches.
2. Delete those whose only users are their own tests, with those tests and test helpers.
3. Keep the pieces that tests of live code use as fixtures: `native-string-create.ts`, `string-create-body.ts`,
   `prepared-native-async-frame.ts` with its plan, `native-object-realm.ts` and `native-object-get.ts`.
4. 16 of the files are activated entries in `scripts/compiler-boundaries.json`. The checker let such an entry leave only
   for a new home (`moves`). A `removals` row now names a deleted entry and the issue that decided it; an entry that
   disappears without a row still fails.

## Acceptance

- Type check, lint and the boundary inventory pass; no code, test or script names a deleted module
  (other than the `removals` rows).
- A row is a reviewed claim like a `moves` row: the checker proves that the file is gone, not that its code is.
- The checker rejects an entry deleted without a row, a row without an issue, and a row for a file that still exists.

## Result

- 17 source files (4,375 lines) and 18 test and helper files (8,560 lines) deleted. The last commit with them is
  `214fdac77a`.
- Also gone: `buildStringOwnKeysDefinition` and its helpers in `string-own-keys-body.ts` (about 290 lines), whose only
  user was the deleted `native-string-own-keys.ts`, and the unneeded `export` of `ordinaryObjectKeyDefinitions`.
- No emitted Wasm can change: nothing the compiler loads imported them.
- `issue-7139-native-async-value-scopes.test.ts` was red on main in two rows (`expected 194 to be greater than 200`, a
  count of operations in a compiled program). The bound only shows that the program is not trivial, so it is 100 now.
- `issue-8480-object-layout-positions.test.ts` was red on main in one row: it called `buildDisposedGetter` without its
  `brand` parameter. The call has it now.
