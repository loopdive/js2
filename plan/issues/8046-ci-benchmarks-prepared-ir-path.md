---
id: 8046
title: "CI benchmarks measure only the Prepared IR path (parent)"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: hard
task_type: refactor
area: ci, benchmarks, compiler
sprint: current
goal: ir-full-coverage
related: [7354, 7687, 7829, 7833, 4576, 3904]
---

# CI benchmarks measure only the Prepared IR path

Parent issue. It lists the children and holds the measurements they share; it has no code of its own.

## Decision (project lead, 2026-12-16)

Every CI benchmark workflow measures the Prepared whole-program path only
(`wholeProgram: { kind: "prepared-program-required", version: 1 }`), the path the IR migration is measured on
(CLAUDE.md, "IR migration"). The published series continue under their current names, so the history stays one
line per series:

- `npm-compat-refresh.yml`: the npm-compat perf lanes in `npm-compat-perf.json` (Acorn and the other packages).
- `benchmark-refresh.yml`: `benchmarks/run.ts`, the playground sidebar, size, browser-runtime and Wasmtime
  hot-runtime generators.

The JS-host lane is sunset, so it gets no IR successor. The DOM series also need JS host imports. They pause until
the Prepared path has the DOM capability (#8053) and then continue on it.

## Children

| Issue | What | Blocks the switch |
|---|---|---|
| #8049 | Dynamic-value widening chain: locals, function results, f64 consumers | yes, the main blocker |
| #8050 | `export function` in a non-entry source is internal linkage | yes |
| #8051 | String-builder invariant crash in a TS `s += a[i]` loop | yes, for the npm-compat driver |
| #8052 | Linear backend: `__ir_array_literal has no canonical declaration` | yes, for the linear series |
| #8053 | DOM capability on the Prepared path | DOM series only |
| #8054 | Switch the benchmark harnesses and workflows to the Prepared path | the switch itself |
| #8055 | `String.prototype.repeat` on the Prepared path | 3 suite benchmarks |
| #8056 | `js.closure.call` in a program that creates no function value | 2 suite benchmarks |

#8054 lands last. Until the blockers are fixed, switching would publish mostly failed rows.

## Measurements (2026-12-16)

All runs are local, not CI. The Prepared compile used `compile` / `compileMulti` from
`src/test262/test262-prepared-entry.ts`. Each run checked the Wasm result against the JS reference value.

**Acorn 8.16.0, runtime-dynamic workload** (`parse` of its own 226 KB dist bundle). Run on main `6d7ca8d0`,
standalone, no wasm-opt:

- Compiled with 0 imports and 0 abort bodies; the checksum matched Node (422 = 422).
- Median of 9 runs: Wasm 87.9 ms, Node 9.9 ms, which is **11.2 % of V8**. For comparison, the legacy
  `standalone · runtime dynamic` lane in `npm-compat-perf.json` shows about 7.4 %.
- Compile time about 166 s; binary 4.5 MB before wasm-opt.
- The driver needed workarounds that #8049, #8050 and #8051 remove:
  - a typed TS entry with a number signature, because JSDoc types nothing on the native lane (#7667);
  - an export list instead of `export function` in the JS driver;
  - no top-level driver state;
  - `Number(...)` around the accumulated value;
  - `join` instead of a `+=` string loop.

**`benchmarks/suites` without DOM, 24 benchmarks.** Run on main `90928f3` with the #8050 change applied:

| Form | standalone | linear |
|---|---|---|
| TypeScript, as written | 1/24 | 1/24 |
| type-stripped JS behind a typed TS `run()` entry | 3/24 | compiler crash (#8052) |

First refusals, JS form, standalone (21 failing):

| Count | Refusal | Issue |
|---|---|---|
| 11 | `assignment to "sum" (f64) got dynamic` (or `count`, `total`, a captured `sum`) | #8049 |
| 5 | `a dynamic value flows into number without a conversion (ReturnStatement)` | #8049 |
| 3 | `method call .repeat(...) on string not in slice 4` | #8055 |
| 2 | `dynamic operation js.closure.call:N in a program that creates no function value …` | #8056 |

First refusals, TS form, standalone (23 failing):

| Count | Refusal |
|---|---|
| 11 | `resolver cannot register vec for number[] annotation` |
| 7 | `array annotation … must be number[] or a certified async vector` |
| 3 | `.repeat` (#8055) |
| 1 | dynamic → number at a return |
| 1 | dynamic → f64 assignment |

The TS form is not the target: the benchmarks are ECMAScript workloads. #8054 runs them as JS behind a typed
entry, like the npm-compat drivers.

**DOM.** The playground `dom.ts` refuses first on #8050. With #8050 applied, it refuses on
`unsupported type in Phase 1 (el)`, a DOM element type (#8053). The suite DOM benchmarks refuse on
`module binding document has no exact typed storage`.
