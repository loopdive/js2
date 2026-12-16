# js2wasm

Direct AOT compilation from JavaScript and TypeScript to machine code (current target WebAssembly GC).

> **Status: early-stage research prototype — a tech demo, not a production-ready compiler.**
> `js2wasm` is an experimental ahead-of-time JavaScript/TypeScript-to-WasmGC compiler under active development. It explores one specific point in the design space: full ECMAScript backwards compatibility via direct AOT compilation, with no JavaScript engine or interpreter bundled into the output. It does **not** claim production readiness, full language coverage, or stable APIs — expect rough edges, gaps, and breaking changes. Beyond the auto-updated conformance figure below, live numbers live in **[STATUS.md](./STATUS.md)** (they change frequently and are not otherwise duplicated here).

`js2wasm` compiles source code into WasmGC binaries without embedding a JavaScript interpreter or shipping a bundled runtime. That avoids the runtime tax common in the interpreter-based and engine-embedding approaches — where a JavaScript interpreter or full engine is compiled to Wasm and shipped inside every module — and keeps the output aligned with Wasm-native deployment models.

`js2wasm` is a free and open-source project developed by **Loopdive GmbH** and released under the **Apache License 2.0 with LLVM Exceptions**. It is developed fully in the open, including its agentic engineering workflow: the repository contains the compiler source, the complete planning surface (`plan/`), and the agent coordination infrastructure (`.claude/`) that a small team uses to ship fixes in parallel.

Conformance is measured on the standalone path and auto-updates on every merge to `main`:

<!-- AUTO:conformance-standalone-start -->

**standalone (host-free) test262 conformance**: 42,484 / 48,232 (88.1 %)

<!-- AUTO:conformance-standalone-end -->

The line above is the **standalone path** (`--target standalone`/`wasi`): pure WasmGC with no JS host, measured host-free. Every environment compiles with this same native semantic core (#6708). A JavaScript environment — the `gc` target for `web`/`node`/`deno`, leaving main with #8057 (kept on branch `js-host-mode`) — adds only the value adapter at the module boundary, explicit platform capabilities (console, timers, DOM, …), and named opt-in accelerators (`--host-accelerator regexp|date|…`). The separate JS-host test262 lane was retired on 2026-10-12 (#6979); its frozen history stays on the [Test262 report](https://js2wasm.loopdive.com/benchmarks/report.html) trend graph as a background series.

<!-- AUTO:conformance-scope-start -->

The figure above is scored against **48,232** official tests (47,146 ECMAScript standard + 1,086 Annex B). The 503 TC39 proposal-stage tests are excluded.

<!-- AUTO:conformance-scope-end -->

Full breakdowns, the trend graph, and benchmarks are in **[STATUS.md](./STATUS.md)**, the [Playground](https://js2wasm.loopdive.com/playground/), and the [Roadmap](./ROADMAP.md).

## Value proposition

Most JavaScript-on-Wasm systems work by putting a JavaScript engine inside a Wasm module. That approach inherits good compatibility, but it also inherits the cost of shipping and initializing the engine. `js2wasm` takes the opposite approach:

- **Direct AOT compilation to WasmGC** instead of interpreter bundling
- **No embedded JS engine or interpreter** in the deployed module — no runtime tax just to execute application code
- **Wasm-native deployment model** for runtimes, serverless platforms, and embedded hosts

This matters for infrastructure workloads where artifact size, cold start, density, and host integration are first-order constraints — edge and serverless runtimes, Wasm-first platforms, plugin and extension systems, embedders that want JavaScript semantics without shipping an interpreter, and desktop applications that want a lighter, safer alternative to Electron-style runtime bundling (e.g. shipping compiler output as executable Wasm artifacts under a host like Tauri instead of bundling a full browser-plus-JS-engine).

It may also matter for security boundaries — supply-chain defense, plugin systems, multi-tenant execution — but compiling to Wasm is not one by itself. A compiled module in a JavaScript host reaches the outside world only through its import object, so the host decides what it can touch; the default JS-host import object exposes the host's global object. Runtime `eval` / `new Function` strings are governed by the `dynamicCode` policy: only the default, `"deny"`, keeps them from running outside the module; `"evaluator"` runs them in a realm or Worker you supply (separate globals, not a security boundary); `"hostEval"` and `"native"` run them with the host's globals. See [Isolated JS-host eval](docs/js-host-eval-isolation.md).

The open question the project is testing is whether direct AOT compilation can become a viable alternative to bundling a runtime for these workloads. That is not settled — it is what the conformance and benchmark work is investigating.

## AOT JavaScript compilation landscape

There are several established ways to get JavaScript running on WebAssembly. Each makes a different, reasonable trade-off, and most have years of engineering behind them. The point of this map is not to rank them — it is to locate the specific gap `js2wasm` is exploring, described by architecture rather than by product:

- **Interpreter-based approach** — compile a JavaScript *interpreter* to Wasm and run the user's program on top of it. Gets broad ECMAScript compatibility more or less for free, because a real interpreter is doing the work. The cost: every deployed module ships and initializes the interpreter, which adds size and startup overhead and means application code runs interpreted rather than compiled.

- **Engine-embedding approach** — compile a full production JavaScript *engine* to Wasm (optionally specialized per-script, e.g. via partial evaluation). Inherits mature, battle-tested engine semantics and very high compatibility. The cost: the engine is large, and even when specialized the engine itself is still part of what ships.

- **Typed JS/TS subset languages** — a statically typed language with JavaScript-like or TypeScript-like syntax that compiles ahead of time to compact Wasm. Output is small and fast precisely *because* it deliberately does **not** accept full ECMAScript: dynamic semantics are excluded by design and the type system is the contract. Excellent when you can write to that language; not a path to running existing JavaScript unchanged.

- **Linear-memory AOT compilers** — compile JavaScript ahead of time to Wasm using linear memory, implementing object model, allocation, and (typically) a garbage collector inside the module. This shares the "compile, don't embed a runtime" goal; the distinguishing axis from `js2wasm` is the lowering target (linear memory and a self-managed heap vs. host-managed WasmGC) and, in current projects, how much of full ECMAScript compatibility is an explicit goal.

**Where `js2wasm` sits.** Direct AOT compilation to **WasmGC** (objects, closures, and arrays lower to host-managed GC structs/arrays/references), with **full ECMAScript backwards compatibility as the explicit goal**, and **no JavaScript engine or interpreter bundled into the output**. Where the compiler can prove stable types and shapes it lowers them directly; where JavaScript stays dynamic it inserts guards, boxed representations, or host fallbacks.

The structural observation behind the project is that this *combination* of trade-offs is largely unoccupied: the typed-subset languages excluded full ECMAScript compatibility on purpose; the linear-memory AOT compilers do not currently center it; and the interpreter-based and engine-embedding approaches reach compatibility only by shipping a runtime. Targeting WasmGC + full backwards compatibility + no bundled runtime is a point that has not been seriously attempted. Projects in this category usually take years to reach meaningful semantic coverage; a large part of the Loopdive thesis is that an AI-native compiler workflow can compress that timeline substantially without giving up on the harder target.

## Current status

What exists today:

- one native semantic core passing a substantial subset of Test262 (the figure above), the same in standalone Wasm and in a JavaScript environment
- a public browser [Playground](https://js2wasm.loopdive.com/playground/)
- continuous conformance and benchmark reporting on every change
- a JavaScript environment that adds a value adapter, explicit capabilities and named accelerators (`--host-accelerator`) on top of that core

## Quick start

Install dependencies:

```bash
pnpm install
```

Compile a file:

```bash
npx js2wasm input.ts          # writes input.wasm (+ .wat, .d.ts) into your current directory
npx js2wasm input.ts -o dist  # -o is an existing output DIRECTORY, not a file
```

The compiler derives the output name from the input basename; `-o <dir>` chooses
the directory to write into (it must already exist). The default (JavaScript-environment) build
also emits an `input.imports.js` helper — see [Compile modes and imports](#compile-modes-and-imports).

Programmatic API:

> The compile functions — `compile`, `compileMulti`, `compileFiles`,
> `compileToWat`, `compileProject`, and `createIncrementalCompiler().compile` —
> are async: they return a `Promise`, so `await` them. This keeps the optional
> Binaryen optimizer out of standalone bundles by loading it lazily only when
> `optimize` is requested.

```ts
import { compile } from "@loopdive/js2";

const result = await compile(
  `
  export function add(a: number, b: number): number {
    return a + b;
  }
`,
  { target: "standalone" },
);

if (result.success) {
  // standalone modules have no host imports, so {} is sufficient
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  console.log((instance.exports as any).add(2, 3)); // → 5
}
```

Standalone CLI bundle:

```bash
pnpm run build:standalone-cli -- --minify
deno compile -A --no-check -o js2wasm dist/js2wasm-standalone.mjs
# or:
bun build --compile --target=node --outfile js2wasm dist/js2wasm-standalone.mjs
```

`build:standalone-cli` creates a relocatable `dist/js2wasm-standalone.mjs`
bundle for native-executable workflows. Unlike the normal npm library build, it
bundles the core compiler dependencies and embeds TypeScript's `lib.*.d.ts`
declarations, so the generated file does not need to remain next to
`node_modules/typescript/lib` after it is moved or compiled. The `--ts7`
preview backend and Binaryen optimizer remain development/optimization opt-ins
and are not bundled into this standalone artifact. If you use `-O` with the
standalone CLI, install `binaryen` next to the runner or put `wasm-opt` on PATH;
you can also run `wasm-opt` directly on the emitted `.wasm` afterward.

Runtime requirements: the package needs Node.js ≥ 20 (`engines` in
`package.json`). Deno ≥ 2.8.1 and Bun ≥ 1.3.14 are only needed for the optional
`deno compile` / `bun build --compile` steps above; they are not package
dependencies.

### Compile modes and imports

The imports a module needs depend on the compile target:

- **JavaScript environment** (`target: "gc"`; leaving main with #8057, kept on branch
  `js-host-mode`) emits runtime
  imports — a `string_constants` module plus `env.*` helpers such as
  `__box_number`, `__extern_get`, and `__throw_reference_error`. These are
  supplied by the js2wasm JS runtime, so instantiating with an empty `{}`
  throws `Import #0 "string_constants": module is not an object or function`.
  Use this mode when you run the output alongside the JS runtime that provides
  those imports. They are the value adapter and platform capabilities only:
  ECMAScript semantics run in the same native core as standalone, and a host
  implementation (RegExp, Date) is used only when you name it with
  `--host-accelerator`. The result carries a ready-to-pass `result.importObject` that
  wires those host helpers for you — pass it straight to
  `WebAssembly.instantiate` with no hand-wiring:

  ```ts
  const r = await compile(
    `export function add(a: number, b: number): number { return a + b; }`,
    { target: "gc" },
  );
  const { instance } = await WebAssembly.instantiate(r.binary, r.importObject);
  (instance.exports as any).add(2, 3); // → 5
  ```

  Runtime `eval` / `new Function` strings throw `EvalError` by default
  (`dynamicCode: "deny"`); they can instead use an isolated JS evaluator
  while the AOT Wasm instance stays in its original host. See
  [Isolated JS-host eval](docs/js-host-eval-isolation.md).
- **Standalone mode** (the default: no `target`, or `target: "standalone"`; also `target: "wasi"`) emits a
  pure WasmGC module with Wasm-native intrinsics and **no host imports**, so it
  instantiates with `WebAssembly.instantiate(binary, {})` and runs anywhere
  WasmGC is available. Prefer this for portable, host-independent output — it is
  what the snippet above uses.

Useful local commands:

```bash
pnpm typecheck
pnpm lint
npm test
pnpm run test:262
pnpm dev
```

### Exact Test262 selections

The default Test262 runner discovers its maintained category list. For an
auditable original-file cohort that includes a path outside that list, pass a
newline-delimited canonical `test/...` manifest instead:

```bash
TEST262_EXACT_MANIFEST_FILE=scripts/test262-es2015-11778-manifest.txt pnpm run test:262
```

Exact manifests are validated against the provisioned Test262 corpus before a
compiler build, then snapshotted so completion is checked against the original
selection. They cannot be combined with `TEST262_PATH_FILTER` or
`TEST262_PATH_FILTER_FILE`. The committed ES2015 manifest contains 11,778
original paths, including 74 `intl402` paths omitted by default discovery; it
is a selection/completeness input, not evidence that those paths pass at
runtime.

To independently cross-check compiler compatibility with test262.fyi's
literal, unmodified harness assembler, initialize its optional data submodule
and run the separate comparison lane:

```bash
git submodule update --init --checkout test262-fyi/data
pnpm run test:262:fyi -- --filter built-ins/Array --limit 20
```

This lane uses `test262-fyi/data/runner/read.js` to concatenate the host shim,
upstream `assert.js`, `sta.js`, metadata `includes`, and each raw test body. The
canonical `pnpm run test:262` runner and CI use the same literal-harness
contract; this optional lane cross-checks their assembly against test262.fyi's
own reader and reports its score separately. Neither verdict path uses
`wrapTest()` or a synthetic preamble. Omit the filter and limit for a full run;
use `--help` for output and target options.

## Running compiled output

`js2wasm` emits WasmGC modules that use several post-MVP WebAssembly proposals.
Most are on by default in current engines, but **WasmGC and typed function
references are not enabled by default in stable Wasmtime**, so a bare
`wasmtime out.wasm` fails with a validation error until they are turned on.

Enable exactly the proposals the compiler emits:

```bash
wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y out.wasm
```

The proposals the compiler actually relies on are:

| Proposal | Wasmtime `-W` flag | Why js2wasm needs it |
| --- | --- | --- |
| Garbage collection | `gc=y` | objects, arrays, closures lower to GC structs/arrays |
| Typed function references | `function-references=y` | required by GC; typed `call_ref` for closures |
| Exception handling | `exceptions=y` | `throw` / `try` / `catch` lowering |
| Tail calls | `tail-call=y` | `return_call` optimization in tail position |

Bulk memory, sign-extension, saturating float-to-int, multi-value, mutable
globals, and reference types are also emitted but are enabled by default in
current Wasmtime, so they do not need explicit flags. `js2wasm` deliberately
avoids the custom-descriptors proposal, which stable Wasmtime does not yet
accept.

**Do not use `-W all-proposals=y`.** It also enables the **stack-switching**
proposal, which Wasmtime does not support in its default compiler configuration —
the runtime then fails at module load with `the wasm_stack_switching feature is
not supported on this compiler configuration` and exits before running anything,
regardless of module content (js2wasm output contains zero stack-switching
opcodes). Stick to the targeted flag set above.

**Recommended version:** Wasmtime **46+** — earlier releases either reject the
GC types or carry WasmGC bugs that can cause memory leaks or poor performance.

Other standalone runtimes: WasmGC support in WAMR and WasmEdge is still
maturing, so compiled output is not guaranteed to run there yet. Browser hosts
(Chrome 119+, Firefox 120+) and Node.js 22+ run the `gc` target without extra
flags. `Promise.try` (Node 23+) is polyfilled by the js2wasm JS runtime on older
engines, so the declared `engines: node >=20` floor holds without a
`Promise.try` gap (#6440).

For reading STDIN and writing STDOUT/STDERR from standalone (`--target wasi`)
output, see [docs/standalone-io.md](./docs/standalone-io.md).

## Current coverage and limitations

`js2wasm` passes a substantial subset of Test262 — enough that a
large, useful slice of the language works — but there are real gaps, and you
will hit them. The current pass rate lives in [STATUS.md](./STATUS.md) and the
full [Test262 report](https://js2wasm.loopdive.com/benchmarks/report.html);
this section is the qualitative high-level shape, and the report is the
authoritative per-feature detail. Note that Test262 measures conformance to the
ECMAScript *language* specification — it does **not** cover Web APIs, Node.js
host behavior, or whether an arbitrary real-world npm package runs unchanged. A
high pass rate is necessary but not sufficient for "runs real JavaScript."

**Solid** (broadly works):

- arithmetic, comparison, and scalar operations
- functions, closures, recursion, and most control-flow forms
- classes, inheritance, methods, and object operations
- arrays and array methods, destructuring, spread, template literals
- strings and common string methods
- `try`/`catch`/`finally` and `throw`
- `async`/`await`, generators, and iterators

**Partial** (works in common cases, with gaps):

- standard-library built-ins — many are implemented, but not the full surface;
  some methods are missing or only handle the common overloads
- `Map`, `Set`, `RegExp`, `JSON` — present but not fully spec-complete
- getters/setters and other highly dynamic patterns — limited

**Gaps** (implemented to a degree, not spec-complete — the measured pass rate
of each area is in the generated table in [STATUS.md](./STATUS.md)):

- runtime `eval` and dynamic `Function` construction — constant strings are
  compiled away; runtime strings go through a `dynamicCode` policy (an isolated
  evaluator in a JS host; an interpreter-backed provider standalone). See
  [Isolated JS-host eval](docs/js-host-eval-isolation.md) and
  [the eval design](docs/architecture/runtime-eval-interpreter.md)
- `Proxy` / `Reflect`, `Temporal`, `SharedArrayBuffer` / `Atomics`, `WeakRef` /
  `FinalizationRegistry` — present, with the gaps shown in that table
- dropping in an arbitrary npm package unchanged — not guaranteed

If a pattern you rely on does not work, check the
[Test262 report](https://js2wasm.loopdive.com/benchmarks/report.html) or
open an issue.

## FAQ

**Won't you eventually re-implement a JavaScript engine?**
That is the real risk, treated as an empirical question, not a solved one. The
design is compiled-code-first: resolve what can be resolved statically and lower
it directly, with no interpreter on the common paths. The genuinely unstatic
corners (`eval`, dynamic `Function`) go through a small interpreter fallback that
runs only on those paths — not a full engine in every module (see
[the eval design](docs/architecture/runtime-eval-interpreter.md)). Whether that
fallback stays small, and how much real code avoids it, is what the prototype is
testing. If compatibility turns out to require shipping an engine, that is a
negative result worth knowing. (For why *not* to just embed an interpreter or
engine outright, or extend a typed subset, see
[the landscape map above](#aot-javascript-compilation-landscape).)

**Why WasmGC rather than linear memory?**
WasmGC gives the compiler host-managed structs, arrays, references, and function
references, which map onto JavaScript objects, closures, and arrays fairly
directly and let the host GC manage memory instead of shipping a collector inside
the module. Linear-memory AOT compilation is a legitimate alternative with its
own trade-offs (more control, broader runtime support today, but a self-managed
heap); `js2wasm` keeps a linear-memory backend, selected with `target: "linear"`
(`--target linear`; `--target wasi` is WasmGC-based), so this is a per-target
choice rather than a one-way bet. See the
[ADRs](./docs/adr/README.md) for the reasoning.

**What is the realistic timeline to production-ready?**
Unknown, and a firm date would be a guess dressed up as a commitment. The
viability of the core bet — full ECMAScript backwards compatibility, AOT-compiled
to WasmGC, no bundled runtime — is still being established. The conformance and
benchmark trends are public so progress can be judged from data. Until they say
otherwise, treat it as something to evaluate, not to deploy.

## Methodology

Loopdive develops `js2wasm` with an **Automated Agile Team** model. The goal is not novelty for its own sake — it is to compress the feedback loop between product intent, compiler implementation, and conformance verification. This is a bet that a tight, automated feedback loop lets a small team iterate on a hard compatibility target faster than a conventional one would; whether that bet pays off is part of what this prototype is testing.

### Operating roles

- **Product Owner**: defines goals with the human stakeholder, plans sprints, prioritizes work, and keeps the backlog aligned with the product surface.
- **Technical Delivery Lead**: orchestrates sprint execution, coordinates task flow, manages merge discipline, and owns process retrospectives.
- **Compiler Engineer (AI)**: implements ECMA-262 behavior, compiler pipeline changes, WasmGC lowering, and code generation details.
- **QA Engineer (Automated)**: runs CI-based conformance and regression feedback loops, especially around Test262 trend tracking and behavioral drift.
- **Architect (Human / Loopdive)**: owns system design, strategic constraints, runtime boundaries, and platform-facing product decisions.

### Open agentic development

The workflow is not hidden behind a consultancy. It is **in this repository**:

- `plan/issues/` — one file per open and completed work item: the problem, acceptance criteria and status, plus an architect-written implementation plan for the harder ones (about one in five carries one)
- `plan/log/dependency-graph.md` — current priorities and what's blocked on what
- `plan/issues/sprints/` — sprint plans and retrospectives
- `.claude/agents/` — agent role definitions (product owner, architect, tech lead, developer, senior developer)
- `.claude/hooks/` — safety scripts (pre-commit gates, path checks)
- `.claude/skills/` — reusable workflow protocols (test-and-merge, self-merge, harvest-errors)
- `.claude/memory/` — accumulated feedback and learnings shared across sessions

Anyone with a [Claude Code](https://docs.claude.com/claude-code) subscription can clone the repo, spawn a `developer` agent from `.claude/agents/developer.md`, point it at a `status: ready` issue under `plan/issues/`, and contribute a real fix through the same pipeline the core team uses. See [CONTRIBUTING.md](./CONTRIBUTING.md) for the agentic contribution path.

For a long-form, technical account of the methodology — how the team is structured, how correctness is anchored across multiple test suites, where the human/agent decision boundaries are drawn, what has gone wrong, and how the methodology has evolved — see [`docs/methodology.md`](./docs/methodology.md). It is written for senior engineers who are skeptical but curious, cites concrete numbers, names the failure modes the team has hit, and synthesizes the raw planning material in `plan/` (the primary source if the two ever diverge).

## Testing

`js2wasm` validates correctness through three complementary test layers:

- **Unit & equivalence tests** — `npm test` (vitest). Targeted regression coverage and JS↔Wasm equivalence assertions. See `tests/equivalence/`.
- **Test262 conformance** — `pnpm run test:262` runs the ECMAScript test suite and reports per-edition / per-path pass rates. The headline figures are scored against the official scope (proposals excluded; the exact denominator is generated in the conformance section at the top). CI runs the sharded run in the merge queue, not at PR time, and the [report](https://js2wasm.loopdive.com/benchmarks/report.html) is regenerated on each merge.
- **Differential testing vs V8** — `pnpm run test:diff` (#1203). For each program in `tests/differential/corpus/`, the harness runs Node-V8 directly and the compiled `.wasm` and compares stdout. test262 measures spec compliance; differential testing measures whether real programs actually produce the right answer. CI gates each merge candidate (in the merge queue, not at PR level) on a delta against `benchmarks/results/diff-test-baseline.json` — no new mismatches allowed. That baseline is re-landed on every push to `main` by the `refresh-baseline` job in `.github/workflows/diff-test.yml`, so the delta stays attributable to the candidate; refresh it by hand with `pnpm run test:diff && pnpm run test:diff:gate -- --update`. Use `pnpm run test:diff:triage` to bucket mismatches by category for follow-up filing.

## Licensing

This repository is licensed under the **Apache License 2.0 with LLVM Exceptions**. See [LICENSE](./LICENSE).

- Source code in this repository is available under **Apache-2.0 WITH LLVM-exception**
- Community contributions are accepted under the contributor terms described in [CONTRIBUTING.md](./CONTRIBUTING.md)

Additional contributor workflow details, including CLA terms, are in [CONTRIBUTING.md](./CONTRIBUTING.md).

## Architecture decisions

The foundational design choices behind `js2wasm` — why WasmGC instead of linear memory, why AOT instead of an embedded engine, how TypeScript annotations are treated, how closures are lowered — are documented as Architecture Decision Records in [`docs/adr/`](./docs/adr/README.md). Each record states the context, the decision, and the consequences in 200–600 words. Start with [ADR-002 (architectural approach)](./docs/adr/0002-architectural-approach.md) and [ADR-001 (hybrid compilation strategy)](./docs/adr/0001-hybrid-compilation-strategy.md); the rest are sub-decisions within that frame.

## Further reading

- [Playground](https://js2wasm.loopdive.com/playground/)
- [Status & live numbers](./STATUS.md)
- [Roadmap](./ROADMAP.md)
- [Architecture Decisions](./docs/adr/README.md)
- [Architecture Notes](./CLAUDE.md)
- [Contributing](./CONTRIBUTING.md)

## Trademark disclaimer

JavaScript is a trademark or registered trademark of Oracle in the United States and other countries. This project is independent from Oracle and is not endorsed by, sponsored by, or affiliated with Oracle.
