---
id: 7924
title: "Prepared path: the builtin-function matcher tests each run-time metadata type once"
status: done
created: 2026-12-08
updated: 2026-12-08
completed: 2026-12-08
priority: high
feasibility: high
reasoning_effort: medium
horizon: s
sprint: current
goal: acorn-dogfood
parent: 7684
related: [7920, 7821]
---

# The builtin-function matcher tests each run-time metadata type once

## Problem (measured)

On main + #7985 (`1d0ebd54`, 2026-12-08), a CPU profile of acorn's warm self-parse on the Prepared Standalone path
(Node 22, 4-core cloud box, `node --cpu-prof` over 15 parses) puts 15.3 % of self time in the native realm's
`builtins:match`. On the Codex integration branch (#7821, `dd7fc4f8`) it is 25.5 %.

`match` (`buildBuiltinFunctionMatchDefinition`, `src/runtime/wasmgc/values/builtin-function-bodies.ts`) classifies a
function value as a builtin entry, a source closure or neither. `findOwn`, `get`, `getPrototypeOf` and `bag` call it
for every property access on a function object, such as `F.prototype` in each `new F()`. To keep metadata carriers
out of the source-closure arm it emits one `ref.test` per distinct `metadataTypeIdx`. Each builtin declares its own
closure-metadata type (`native-closures.ts`), so the set de-duplication by index merged nothing. In acorn's build, every
source-closure classification ran 130 `ref.test`s against one structural type; Wasm GC's isorecursive
canonicalization makes the 130 declarations one type at run time.

## Implementation Plan

- **Module.** A pure function `runtimeTypeKeys(table, forcedGroups)` in `src/wasm/physical/type-layout.ts`, next to
  `planPhysicalTypeSection`, whose grouping it uses. Two types get the same key when the engine canonicalizes them to
  one type. Types outside recursive groups are keyed by structure, naming referenced types by their keys. Members of
  recursive groups keep unique keys, which is conservative.
- **Reuse, no duplicate.** The structural tokens already existed for the shared runtime rec-group hash
  (`src/emit/canonical-recgroup.ts`). They move to `src/wasm/physical/type-tokens.ts`, with an `outside` naming hook.
  The hash keeps its tokens byte for byte: by default `outside` is still the opaque marker `x`.
- **Access.** `PhysicalModuleReservations.runtimeTypeKey(token)` computes the keys once in the filling phase (types
  are frozen then) under the same forced canonical runtime group that emission uses.
- **Use.** `native-builtin-functions.ts` names each entry's metadata type by the first entry metadata type with the
  same key, so the chosen index is always a metadata type. `match` itself is unchanged.
- **Code-quality criterion.** One structural-token implementation in the tree, no new branch in `match`, and no
  fallback for cases that cannot occur.

## Acceptance criteria

- `match` in a compiled Prepared program has one metadata `ref.test` in its source-closure exclusion (it had one per
  entry), and builtin and source functions are still told apart.
- Key tests cover: names are ignored; fields, parents, finality and mutability are kept apart; plain vs explicit
  open roots follow the binary encoding; func and array types follow their referenced types; recursive groups are
  never merged.
- Acorn's warm self-parse gets faster, and the shared runtime rec-group tests are unchanged.

## Result

- Tests: `tests/issue-7924-builtin-match-type-classes.test.ts`, 6 tests. The touched suites also pass, 258 tests in
  all: `tests/canonical-recgroup.test.ts`, the physical type-layout and module-reservation tests, the native builtin
  function tests and the slot-read tests.
- Acorn self-parse (`/home/user/bench/acorn-ir-bench2.mjs`: one compile of `acorn.mjs` plus a `parseSelf` export,
  30 warm calls; three alternating runs of the saved binaries on a 4-core cloud box, Node 22). The base is main
  `c4f551f9`. Fastest call: base 407–417 ms, this change 288–304 ms, about 28 % less. Medians are noisier on the
  shared box: base 431–560 ms, this change 327–427 ms. V8 on the same box: 7–12 ms. The module also shrinks from
  4,370,288 to 4,369,261 bytes.
