---
id: 8059
title: "Playground: compile every example for target standalone and run it through a browser capability embedder"
status: done
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: website, tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8061, 8062, 8063, 4035, 5384, 3469]
---
# #8059 — Playground on the standalone target

Child of [#8057](8057-remove-js-host-mode-from-main.md) (JS host mode removed
from main). The playground compiled on the default `gc` target and ran through
`buildImports` (the JS-host import set). It now compiles with
`target: "standalone"` and runs through `website/playground/standalone-embedder.ts`,
which supplies only explicit capabilities.

## Measurement (main `8705b0ba`, 2026-12-16)

Each example compiled with `target: "standalone"` (single file via `compile`,
benchmarks via `compileMulti` with `helpers.ts`, as the playground does):

| Example | Compiles | Imports / capabilities | Runs before this change |
| --- | --- | --- | --- |
| dom/calendar.ts | yes | clock@1, dom@1, dom-interaction@1 (11 imports) | yes |
| js/builtins.ts | yes | dom@1 (8 imports) | yes |
| js/async.ts | yes | timers@1 (`__timer_set_timeout`) | yes, but output unreadable |
| js/algorithms.ts | yes | none | yes, but output unreadable |
| js/classes.ts | yes | none | yes, but output unreadable |
| benchmarks.ts + benchmarks/*.ts | yes | none | kernels yes; `main`, `bench_dom`, `bench_style` throw `ReferenceError: document is not defined` |

Findings:

1. `console.*` on plain `target: "standalone"` writes into the in-module
   stdout sink (#3469), but `stripHostBridgeExports` (#4035) removed its
   readout exports `__stdout_prepare`/`__stdout_char` unless
   `hostBridge: "always"`, so no embedder could see the output.
2. dom@1 is certified per source file and all-or-nothing (all eight imports
   used, exact `HTMLElement` handles); dom-interaction@1 is certified for the
   10-unit Calendar shape only (`src/ir/dom-capability.ts`). The benchmark
   card UI lives in `helpers.ts`, so it cannot get the capability → #8061.
3. `Date.now()` in standalone without a selected clock capability is the
   constant 0 (#2164); only `new Date()` selects clock@1. async.ts prints
   "took ~0ms". Rewriting the example to `new Date().getTime()` or dropping
   the timing makes it fail to compile (its timer/promise admission is
   certified for the exact source) → #8062.
4. The benchmark examples and the other examples are the fixture corpus of
   ~80 compiler tests and scripts (`check-ir-fallbacks`, the #3518/#4590/#4591
   prepared-cutover tests, …). Adjusting their source to fit dom@1 would
   rewrite those fixtures, so they are left unchanged here.

## Implementation Plan

- `website/playground/standalone-embedder.ts` (new, one module):
  `instantiateStandalone(result, caps, binary?)` refuses any import that no
  provided capability (clock, timers, dom, dom-interaction; embedder provider)
  owns, passes only the required dependencies to the existing compiled
  capability adapter (`buildCompiledImports`), and exposes `flushStdout`
  (reads the stdout sink incrementally) and `describeError` (renders a native
  exception via `__exn_render_*`). `browserDomRoot(el)` makes an element the
  program's `document.body`.
- `website/playground/main.ts`: compile with `target: "standalone"` (single
  and multi-file), run via the embedder with the preview panel as dom@1 root,
  poll stdout every 100 ms for timer/event output, drop `buildImports`,
  `runtime-wiring.ts`, the DOM-usage sniffing and the `wasm:js-string` line.
- `src/codegen/host-bridge-exports.ts`: keep `__stdout_*` like `__exn_render_*`
  (#5384): the sink exists only when the source prints, and the readout is the
  only way any embedder sees it. No new import; gc output unchanged
  (`emitHostBridge` is true there, the function returns before filtering).
- Tests: `tests/playground-example.test.ts` (calendar) and
  `tests/playground-full.test.ts` (console examples, builtins, benchmarks)
  run through the embedder on standalone.

Acceptance: every example compiles on standalone; calendar, builtins,
algorithms, classes and async run with full behaviour; the benchmark kernels
run; no code path in the playground calls `buildImports` directly.

## Result

| Example | Standalone status |
| --- | --- |
| dom/calendar.ts (default) | works: render, hover, date selection, navigation, Save log |
| js/builtins.ts | works |
| js/algorithms.ts, js/classes.ts | work: output via stdout sink |
| js/async.ts | works; timing shows ~0ms (#8062) |
| benchmarks (Benchmark button) | fib, loop, string, array work; dom and style report an error |
| benchmarks (Run) | card UI fails with `ReferenceError: document is not defined` (#8061) |

Deleted: `tests/issue-3520-runtime-consumer-wiring.test.ts` — it exercised the
deleted playground `runtime-wiring.ts` (JS-host `buildImports` + value
bridge) and the gc load-time runtime; both cases already fail on main
`8705b0ba`.

Not covered: the AST explorer still loads the committed gc-built
`website/public/acorn/acorn.wasm` through the JS-host adapter (#8063).
