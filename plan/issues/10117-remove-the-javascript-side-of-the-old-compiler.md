---
id: 10117
title: "Remove what the old compiler needed from JavaScript: host imports, live objects, boundary policies"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: runtime
language_feature: compiler-internals
goal: ir-full-coverage
related: [8896, 8057, 6979, 8932]
assignee: "ttraenkler/claude-cleanup"
origin: "Project lead, 2026-12-27: remove the leftover lines of the old compiler, first part"
---

# #10117: Remove the JavaScript side of the old compiler

The old compiler (removed by #8896) let a module call JavaScript for much of its work: strings, objects, promises, the
DOM, timers. `src/runtime.ts` and about 50 files under `src/runtime/` answered those calls. No compile makes such a
module any more.

## Implementation Plan

**What a module still imports**, read from the code that adds imports and from 805 proving programs (2026-12-27, main
`bb94d9d0d2`): from `env` the clock, the clock that never goes back, the alarm clock, the random bits, the page and the
linker's exception tag; the two string copies of `wasm:js-string`; WASI; the WebGPU kernels.

**Target structure**

- `src/runtime.ts`: only the entry points of `@loopdive/js2/runtime`. Values go through `runtime/value-bridge.ts`, thrown
  values through `runtime/thrown-value.ts`, printed text through `runtime/console-output.ts`, as before.
- `src/runtime/embedder-hosts.ts`: the functions behind the five services.
- `src/host-import-policy.ts`: one table of the services a module asks its embedder for, by the import's name.
  `src/compiler/import-manifest.ts` reads the same table. An import without a row ends a WasmGC compile.
- `src/runtime/dom-containment.ts`: only the rules that `page-host.ts` uses.
- Deleted: everything else that no entry point reaches.

**What goes from the public interface**, because it had no effect on a module of today: `buildStringConstants`,
`jsString`, `checkPolicy`, `validateExportBoundaryPolicies`, `exportBoundaryPolicies`, `marshal: "live"`, and the options
`globalSandbox`, `ambientCompatibility`, `dynamicCode`, `runtimeEvalProvider` and `jsxRuntime` of `buildImports`. A
helper file `*.imports.js` written by an earlier version keeps working: the arguments that it passes in addition are
ignored.

**Acceptance criteria**

- The same bytes for the proving programs (`scripts/prepared-byte-identity.mts`): the compiler itself does not change.
- Every test that covers what stays gives the verdict it has on main.
- No file under `src/runtime/` that no entry point reaches.
- Quality: no second table of the same names, no option without effect. The third parameter of `buildImports` stays
  without effect, because users and about 800 test files pass it by position.

## Not part of this

`src/interp` and `src/experimental`, the DOM operations in `src/ir/from-ast.ts`, and the `host` target of
`src/ir/runtime/host-capabilities.ts` are unused as well. Each needs its own decision.

## Result

- About 15,300 lines of `src` less, and about 6,000 lines of tests that only tested them.
- A program's bytes do not change: `scripts/prepared-byte-identity.mts` gives the same for all proving programs.
- A Boolean that a module answers is `true` for 1 and `false` for 0. The check for any other number is gone, because no
  module can answer one.
- Tests: `tests/issue-10117-host-side.test.ts` (thrown values, the clock of TypeScript and Python programs, instances of
  another realm, older helper files) and `tests/issue-4401-host-import-policy.test.ts` (the table).
