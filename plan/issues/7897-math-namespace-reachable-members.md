---
id: 7897
title: "Native Math namespace: embed only the members a program can reach"
status: backlog
created: 2026-12-06
updated: 2026-12-07
priority: medium
feasibility: medium
reasoning_effort: high
task_type: implementation
area: codegen, stdlib
goal: ir-full-coverage
horizon: m
assignee: ttraenkler/T-main-red
related: [7895, 7896, 7566, 7665]
---

# #7897 — the native `Math` namespace carries every library body

## Problem

Measured for #7895 (sample corpus of `scripts/byte-diff-corpus.mts`, base main c4019762, 2026-12-06): 1366 of the
2226 binaries that compile embed all 21 `Math_*` library bodies, whether or not the program calls a `Math` member.
Example: `test262/test/annexB/built-ins/escape/to-string-observe.js` never names `Math`, and its 302 KB module
holds every body.

The chain: building the realm global object calls `appendStandaloneGlobalNamespaceSeeds`
(`src/codegen/standalone-global-object-carriers.ts`), which puts `Array`, `Object`, `JSON`, `Math`, `Proxy` and
`Reflect` on it. `builtin-ctor-own-props.ts` then defines every `CTOR_STATIC_METHODS` member of the namespace as a
real closure, and each `Math` closure emits its library body. A script-level `var` is enough to build the global
object.

Consequences: binary size for every such program, and every `Math` library port (#7566, #7665, #7895) changes the
bytes of all of them on the JS target (gc), not only of programs that call the ported member.

## Measured saving (2026-12-07)

Prototype, not committed: `"Math"` removed from the namespace list in `appendStandaloneGlobalNamespaceSeeds`, on main
124e8da0. Both sides compiled the 1366 sample programs that embed the Math bodies (the set #7895's A/B found), with
`byte-diff-corpus`'s options (gc "default" and wasi):

| | Programs | Saving per binary |
| --- | --- | --- |
| Upper bound (Math never seeded) | 1366 / 1366, 0 compile failures | median 25.7 KB (8.3 % of a median 309 KB), max 28.9 KB; 35.2 MB in all |
| The predicate that ships (below), estimated by a source-regex approximation of it | 702 / 1366 | median 25.7 KB; 18.0 MB in all |

The saving is far more than the library bodies. Seeding the namespace also builds every member's closure, its
`ToNumber` adapter and the property records. The three programs whose saving is under 1 KB name `Math` themselves
(`playground/examples/js/builtins.ts` among them), which confirms that a static `Math.x` does not go through the realm
object. Which arm makes the predicate true, over those 1366: `this` 391, dynamic code (`eval`, `Function`) 194, a
global-object name (`globalThis`, `self`, `window`, `global`) 79, `with` 23, `Math` 15.

A real test262 run goes through the harness, which itself names the global object, so the saving there is small. The
saving is for ordinary programs.

## Implementation Plan

A Wasm module cannot add a function at run time, so the bodies cannot be created lazily. The route is static: seed the
realm's `Math` namespace only when the program can reach it through the realm object.

- **Predicate**, in `src/shared/intrinsic-prototype-writes.ts`. That walk already computes `spelledNames`,
  `dynamicCodeReferences`, `reflective` (which includes `with`) and the prototype-patch sets once per source file, so
  the predicate extends it instead of adding a second scan. The new export is
  `sourceMayReachNamespaceDynamically(sourceFile, name)`, and the module header's list of exports names it. The rule
  is sound first: a smaller saving is acceptable, and a missed path is a wrong answer. It is true when any of these
  hold:
  1. `spelledNames.has(name)`: `Math` as a reference, binding, key or string (`typeof Math`, `"Math" in o`,
     `{ Math: 1 }`).
  2. A static member access named `Math` on any receiver (`globalThis.Math`, `self.Math`, `this.Math`, `g[0].Math`,
     `o.Math`). `spelledNames` excludes a member read's name by definition, so this arm is needed. Counting every
     receiver is cheap and sound: it covers a global object reached by a route the other arms do not name.
  3. `dynamicCodeReferences.length > 0`: `eval` (direct or indirect) or `Function`, by any name route.
  4. The walk's whole `reflective` flag: a `with` statement, or a use of `constructor`, `getPrototypeOf`,
     `setPrototypeOf`, `__proto__` or `Reflect`. These reach `Object.prototype` without spelling it, so a program can
     install a getter there that receives the global object. For example, with a built-in as the getter:
     `Object.defineProperty(Object.getPrototypeOf({}), "g", { get: [].concat }); g[0].Math`.
  5. Any `this` in the program, except at the top level of a module. This covers top-level arrows (they inherit
     `this` lexically), detached sloppy methods and accessors (`var m = { f() { return this; } }.f; m()`), and strict
     getters reached through an accessor on `Object.prototype` read as a bare name (global lookup calls them with the
     global object as receiver). No finer rule ships.
  6. Any use of a global-object name (`globalThis`, `self`, `window`, `global`) other than a plain read of a static,
     non-`Math` member with no call (`globalThis.foo`). A call (`globalThis.valueOf()`, `globalThis.hasOwnProperty(k)`,
     `globalThis.__lookupGetter__(k)`, a user method on `Object.prototype`), a computed access, an argument, an alias
     and a `typeof` all count. The existing `globalObjectEscapes` / `isInertUse` treat a static member access as inert
     because they answer the write question (#7487), so they are not reused for this arm.
  7. `sourceMayPatchPrototype(sourceFile, "Object")`, which the walk already computes. A patched `Object.prototype`
     can turn even the plain reads that arm 6 exempts into calls (an accessor named `foo`).

  **Which sources are asked: every source of the compile.** That is `[ast.sourceFile]` in `generateModule` and
  `multiAst.sourceFiles` in `generateMultiModule` (`src/codegen/index.ts`), the same population the byte-identity
  gates of `src/codegen/source-scan-predicates.ts` scan. Compiler-injected JavaScript is part of that population:
  - the iterator-statics, process-stdin and Temporal preludes (`injectIteratorStaticsPrelude`,
    `injectProcessStdinPrelude`, `temporalPrelude`) are spliced into the source text before parsing;
  - the test262 harness is assembled into the test's source text.
  The self-hosted library bodies (`src/stdlib/`) are compiled separately, in a dialect that cannot name the global
  object or `Math` as a value, so they cannot reach the namespace. The gate is computed once per compile, from that
  list, and passed to the seed. The yield estimate above (702 / 1366) is for exactly this rule.
- **Gate**, in `appendStandaloneGlobalNamespaceSeeds` (`src/codegen/standalone-global-object-carriers.ts`). It skips
  `Math` when no source file of the compile may reach it. The question comes from the compile's source files, as for
  the other consumers of the walk. No other namespace is gated in this issue; `Array`, `Object`, `JSON`, `Proxy` and
  `Reflect` carry no library bodies, and each would need its own measurement.
- **Unchanged**: static `Math.x` reads and calls (the ambient path and the IR's Math arm), and the Prepared path, which
  builds its own realm. The gate is checked there anyway: `prepared-byte-identity` must stay identical.
- **Tests**, `tests/issue-7897-math-namespace-gate.test.ts`, on gc and standalone:
  - one row per arm and per known escape, each reaching `Math` that way and checking it works:
    - `globalThis["Ma" + "th"].abs(-2)`, `eval("Math.abs(-2)")`, `Function("return Math")().abs(-2)`;
    - `with (globalThis) Math.abs(-2)`, `(function () { return this; })().Math.abs(-2)` in sloppy code;
    - `Object.getOwnPropertyNames(globalThis)` containing `"Math"`, `"Math" in this`;
    - `globalThis.Math.abs(-2)`, `self.Math.abs(-2)`, `globalThis.valueOf().Math.abs(-2)`;
    - `globalThis.hasOwnProperty("Ma" + "th")` returning true;
    - a top-level arrow's `this` (`(() => this)().Math.abs(-2)`);
    - a detached sloppy object method (`var m = { f() { return this; } }.f; m().Math.abs(-2)`);
    - an `Object.prototype` getter read as a bare name, in both forms:
      - `Object.defineProperty(Object.prototype, "g", { get() { return this; } }); g.Math.abs(-2)`;
      - `Object.defineProperty(Object.getPrototypeOf({}), "g", { get: [].concat }); g[0].Math.abs(-2)`
        (a built-in getter, with the prototype reached without spelling it);
  - one row asserting that a program with a script `var` and none of the arms contains no `Math_*` body;
  - one row asserting that same program's observable behaviour is unchanged.

## Acceptance criteria

- test262, both targets: the gc lane and the standalone lane (ordinary pipeline), and the Prepared IR lane for the
  current edition. No pass → not-pass row on any of them.
- Byte A/B on the sample corpus: every changed binary listed, with the reason (expected: the gated programs shrink by
  about 25 KB each, nothing else changes).
- `prepared-byte-identity`: identical. acorn M1/M2. Node 25.
- Owner OK for the gc byte change before merge.
- Code quality per the IR rule: one predicate in the existing walk, no second scan, one gate. The arms are
  conservative by design: no finer `this` rule without its own review.
