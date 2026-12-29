# Project status

js2 is an experimental ahead-of-time compiler. Its JavaScript and TypeScript
pipeline targets WebAssembly with WasmGC or linear memory. Language coverage
is incomplete and APIs can change. Start with the [compiler tour](docs/compiler.md)
to build and run the same function on both backends.

## Test262 conformance

The first figure comes from the [standalone high-water mark](benchmarks/results/test262-standalone-highwater.json).
The [regression check](scripts/check-standalone-highwater.mjs) uses that record
to catch cumulative losses. Its `sha` and `generated_at` identify the measurement.
A new commit can have a different result.

<!-- AUTO:conformance-standalone-start -->

**standalone (host-free) test262 conformance**: 48,621 / 48,621 (100.0 %)

<!-- AUTO:conformance-standalone-end -->

For a particular run, check the [standalone summary](benchmarks/results/test262-standalone-current.json)
for the revision and date. To attribute a score to the IR path, check the
[separate IR results](#how-to-read-the-results). The high-water mark alone
cannot tell you which path executed each test.

The following score and area breakdown come from the [retired JS-host
lane](benchmarks/results/test262-current.json), frozen on 2026-10-12. Use them
for historical comparisons only.

<!-- AUTO:conformance-start -->

**test262 conformance**: 39,379 / 48,232 (81.6 %)

<!-- AUTO:conformance-end -->

<!-- AUTO:conformance-scope-start -->

The JS-host figure is scored against **48,232** official tests (47,146 ECMAScript standard + 1,086 Annex B); the standalone figure against **48,621**. The 503 TC39 proposal-stage tests are excluded.

<!-- AUTO:conformance-scope-end -->

<!-- AUTO:conformance-areas-start -->

Per-area pass rates, retired JS-host (`gc`) lane — frozen 2026-10-12 snapshot. The area rows cover all 48,735 test files the runner scores — 503 more than the headline total, because they include proposal-stage files that the headline figures exclude.

| Area          |   Pass |  Total |   Rate |
| ------------- | -----: | -----: | -----: |
| `language/`   | 19,848 | 23,724 | 83.7 % |
| `built-ins/`  | 18,896 | 23,809 | 79.4 % |
| `annexB/`     |    855 |  1,086 | 78.7 % |
| `harness/`    |    104 |    116 | 89.7 % |
| **All areas** | 39,703 | 48,735 | 81.5 % |

Selected built-ins:

| Feature              | Test262 path                            |  Pass | Total |   Rate |
| -------------------- | --------------------------------------- | ----: | ----: | -----: |
| eval                 | `built-ins/eval` + `language/eval-code` |   320 |   357 | 89.6 % |
| Proxy                | `built-ins/Proxy`                       |   245 |   311 | 78.8 % |
| Reflect              | `built-ins/Reflect`                     |   129 |   153 | 84.3 % |
| Temporal             | `built-ins/Temporal`                    | 3,457 | 4,603 | 75.1 % |
| SharedArrayBuffer    | `built-ins/SharedArrayBuffer`           |    80 |   104 | 76.9 % |
| Atomics              | `built-ins/Atomics`                     |   215 |   389 | 55.3 % |
| WeakRef              | `built-ins/WeakRef`                     |    16 |    29 | 55.2 % |
| FinalizationRegistry | `built-ins/FinalizationRegistry`        |    13 |    47 | 27.7 % |

<!-- AUTO:conformance-areas-end -->

## How to read the results

1. Open the [Test262 report](https://js2wasm.loopdive.com/benchmarks/report.html)
   and select the target and edition. Compare runs with the same test set.
2. Check the [published standalone IR status](https://js2wasm.loopdive.com/benchmarks/results/test262-standalone-ir-status.json).
   For a verified IR run, look for `compilerPathVerified: true` and
   `executionCompilerPath: "ir"`. If the status says `unavailable`, read its
   `reason`. The [site builder](scripts/build-pages.js) handles measured and
   unavailable runs separately. The checkout can contain a placeholder.
3. For module size and startup time, use the [benchmark charts](https://js2wasm.loopdive.com/).
   Check the workload and host before comparing two timings.

The [conformance generator](scripts/sync-conformance-numbers.mjs) maintains
the figures on this page. Run `pnpm run sync:conformance:check` to check them
against the committed records.

## What Test262 does and does not measure

Test262 is the official conformance suite for the **ECMAScript language
specification**. A pass rate against it measures how much of the standardized
*language* — syntax, semantics, built-in objects defined by ECMA-262 — the
compiler implements correctly.

It does **not** measure:

- **Web APIs** (DOM, `fetch`, timers, etc.) — those are host platform APIs, not
  part of ECMAScript.
- **Node.js / host runtime behavior** — filesystem, process, networking, and
  other host surfaces.
- **Whether an arbitrary real-world npm package runs unchanged** — that depends
  on the union of language features, host APIs, and package-specific
  assumptions a given package happens to use.

So a high Test262 pass rate is necessary but not sufficient for "runs real-world
JavaScript." Treat the Test262 figure as a language-conformance signal, not a
drop-in-compatibility guarantee.

## What works today (high-level shape)

The examples below summarize common uses. The historical table above
cannot establish current support for a feature. Check the relevant tests
and run a small example with the target you intend to use.

### Common cases

- arithmetic, comparison, and scalar operations
- functions, closures, recursion, and most control-flow forms
- classes, inheritance, methods, and object operations
- arrays and array methods, destructuring, spread, template literals
- strings and common string methods
- `try` / `catch` / `finally` and `throw`
- `async` / `await`, generators, and iterators

### Cases to check individually

- Built-in methods, including those on `Map`, `Set`, `RegExp` and `JSON`.
- Getters, setters, proxies, reflection and calls that can mutate an object.
- Runtime `eval` and dynamic `Function` construction. The IR compiler can
  handle some [known sets of strings](tests/issue-9378-texts-passed-to-eval.test.ts)
  ahead of time. A call on other text can throw at runtime even when the
  program compiles. On the IR path [`runtimeEvalProvider` has no effect](src/ir-option/options.ts).
- `Temporal`, `SharedArrayBuffer`, `Atomics`, `WeakRef` and `FinalizationRegistry`.
  Test the operations your package uses on the intended host.

## Output characteristics

The compiler emits Wasm functions and includes runtime helpers as needed.
A numeric function can have no imports. Code that uses platform services may
require host imports, and the generated loader can handle values that cross the
JavaScript boundary. Inspect `WebAssembly.Module.imports(module)` before choosing
a host. See [Running outside Node](docs/running-outside-node.md).

Measure compiler time, Wasm module compilation, instantiation, program
initialization and warm calls separately. A smaller module can cost more to
initialize or execute. The [speed guard](benchmarks/speed-guard/time.mjs) measures repeated calls
after module construction and setup.
