# js2wasm Roadmap

## Vision

Compile existing JavaScript and TypeScript ahead of time, preserving ECMAScript
behaviour. Programs should pay for the runtime support they use. The project is
experimental. The [goal graph](plan/goals/goal-graph.md) and
[issue plans](plan/issues/) track work in progress.

## What We've Achieved

### Conformance

The first figure is historical and belongs to the retired JavaScript-host path.
The second is the standalone high-water mark. See [how to read these numbers](STATUS.md#test262-conformance)
before comparing them to a new run.

<!-- AUTO:conformance-start -->

**test262 conformance**: 39,379 / 48,232 (81.6 %)

<!-- AUTO:conformance-end -->

<!-- AUTO:conformance-standalone-start -->

**standalone (host-free) test262 conformance**: 48,621 / 48,621 (100.0 %)

<!-- AUTO:conformance-standalone-end -->

<!-- AUTO:conformance-scope-start -->

The JS-host figure is scored against **48,232** official tests (47,146 ECMAScript standard + 1,086 Annex B); the standalone figure against **48,621**. The 503 TC39 proposal-stage tests are excluded.

<!-- AUTO:conformance-scope-end -->

Test262 covers ECMAScript semantics. The [package tests](tests/dogfood/README.md)
and [differential corpus](tests/differential/corpus/) check additional behaviours
such as parsing a real program and matching the result from Node.js.

### Compilation Modes

The default path prepares the whole program as typed IR. The compiler can
lower it to WasmGC or linear memory. WASI commands use WasmGC by default.
The native executable option builds through LLVM and clang.

- [Compile a first module](docs/getting-started.md)
- [Choose a backend and environment](docs/compiler.md#output-and-execution)
- [Check runtime compatibility](docs/running-outside-node.md)

## Planned Work

The [strategy](plan/STRATEGY.md) sets the course and the rules. Use the
[active goals](plan/goals/goal-graph.md) for the longer list. These
are the questions behind the work.

| Area | How to tell whether a change helps |
| --- | --- |
| Language compatibility | Compare [Test262 verdicts](CONTRIBUTING.md#test262) on the Prepared IR path and protect completed editions. |
| Real applications | Compare results with JavaScript on the same input. For Acorn, compare the complete syntax tree. |
| Performance | Measure compilation, startup and warm execution separately, alongside artifact size and memory use. |
| Portability | Run the same program on both backends. Check required features and imports in the intended environment. |
| Interoperability | Check values and errors crossing the boundary. Keep required host services explicit. |

### Milestones

- Extend [edition coverage](scripts/test262-current-edition.json) without
  losing any tests in a [completed edition](scripts/test262-edition-ratchet-baseline.json).
  Full ECMAScript compatibility remains the long-term goal.
- Broaden the npm workloads that compile and run with matching observable behaviour.
  Multi-file input and [project resolution](docs/compiler.md#choose-the-entry-point)
  are available today.
- Improve repeat builds, source-level diagnostics and profiling. Measure both
  development builds and optimized artifacts.
- Extend interoperability with WASI and the Component Model. The current
  [component workflow](docs/standalone-io.md#as-a-component-of-wasi-03)
  starts from a WASI Preview 1 command.

## Deployment constraints

WasmGC requires engine support. Linear memory changes object storage and can
run on engines without GC support if they implement the other Wasm features
the program uses. WASI hosts must grant access to files the command needs.
A native executable runs with the permissions of its process. Read
[Running code you do not trust](docs/untrusted-code.md) before choosing an
isolation boundary.

## Current Performance

The [benchmark panels](https://js2wasm.loopdive.com/) report results for
specific programs and configurations. Record the compiler revision, target,
compiler path, optimizer, engine and input when comparing runs. Check output
equivalence before interpreting the timings.

## Get Involved

- **Repository**: [github.com/loopdive/js2](https://github.com/loopdive/js2)
- **Playground**: [Live demo](https://js2wasm.loopdive.com/playground/)
- **Conformance report**: [Historical compatibility tracking](https://js2wasm.loopdive.com/benchmarks/report.html)
- **License**: Apache 2.0 with LLVM Exceptions

---

_Dated history is in `git log` for this file; the figures above are generated, so there is no hand-maintained "last updated" date to go stale._
