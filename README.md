# js2wasm

js2wasm compiles JavaScript and TypeScript ahead of time to WebAssembly.
In this checkout, the default compiler builds a typed intermediate representation (IR) of the
whole program. It can store objects in WebAssembly GC or in linear memory.

**Research prototype.** Language coverage is incomplete and APIs can change.
Check [current results](STATUS.md) and test your program before relying on it.

- [Compile and run a first program](docs/getting-started.md) in Node.js, a browser or a WASI runtime.
- [Tour the compiler](docs/compiler.md) from source to two working binaries, with links to the implementation.
- [Choose CLI options](docs/cli.md) or [troubleshoot a runtime](docs/running-outside-node.md).
- [Contribute a fix](CONTRIBUTING.md) and check it against JavaScript.

`js2wasm` is a free and open-source project developed by **Loopdive GmbH** and released under the **Apache License 2.0 with LLVM Exceptions**. It is developed fully in the open, including its agentic engineering workflow: the repository contains the compiler source, the complete planning surface (`plan/`), and the agent coordination infrastructure (`.claude/`) that a small team uses to ship fixes in parallel.

The standalone figure below comes from the [recorded high-water mark](STATUS.md#test262-conformance).

<!-- AUTO:conformance-standalone-start -->

**standalone (host-free) test262 conformance**: 42,560 / 48,232 (88.2 %)

<!-- AUTO:conformance-standalone-end -->

This figure measures standalone conformance. The former JavaScript-host targets
(`web`, `node`, `deno`, `gc`) live on branch [`js-host-mode`](https://github.com/loopdive/js2/tree/js-host-mode).
The [Test262 report](https://js2wasm.loopdive.com/benchmarks/report.html)
retains historical results. Compare runs with the same compiler path, backend
and test selection. The target alone does not identify a whole-program IR run.

<!-- AUTO:conformance-scope-start -->

The figure above is scored against **48,232** official tests (47,146 ECMAScript standard + 1,086 Annex B). The 503 TC39 proposal-stage tests are excluded.

<!-- AUTO:conformance-scope-end -->

See [how to verify an IR result](STATUS.md#how-to-read-the-results),
try the [Playground](https://js2wasm.loopdive.com/playground/) or read
the [Roadmap](ROADMAP.md).

## What ships with a program

The compiler emits Wasm instructions for the application and includes runtime
helpers for operations such as property lookup, coercion and string handling.
For a numeric function the resulting module can have no imports at all. A
program using a clock, timers or other services can require an implementation
from the embedding environment. Check the emitted module's imports before
deploying it. See [running untrusted code](docs/untrusted-code.md) for the
limits of isolation. For background, see the [comparison of compilation strategies](website/docs/whitepaper.md#9-competitive-landscape) and the [design decisions](docs/adr/README.md).

## Quick start

Install the compiler:

```bash
npm install -g @loopdive/js2
```

On Node.js older than 24.14 and on Macs with an Intel processor, npm leaves out the native
optimizer. There, `npm install -g binaryen` makes the output smaller.

Compile a file:

```bash
js2wasm input.ts --target standalone          # writes input.wasm (+ .d.ts, .imports.js) into the current directory
mkdir -p dist
js2wasm input.ts --target standalone -o dist  # dist is an output directory
```

`standalone` is the default on `main`. Release 0.71.0 still defaults to the former
JavaScript-host mode, so name the target there. The
[getting-started guide](docs/getting-started.md) goes from the install to a running
program in Node.js, the browser and Wasmtime.

The target and compiler path have changed independently. In
[0.72.0](docs/release-notes/v0.72.0.md), `standalone` is the default target
and the direct compiler is the default path. Use `--ir` there to request IR.
This checkout defaults to standalone IR and adds `--no-ir`, `--emit-wat`
and `--beside-linear`. Check `js2wasm --version` and `js2wasm --help` for the
installed CLI.

### Compile from JavaScript

Install `@loopdive/js2` locally in your project and run this as an ES module.
The [compile functions](docs/compiler.md#choose-the-entry-point) are asynchronous.

```js
import { compile } from "@loopdive/js2";

const result = await compile(
  "export function add(a: number, b: number): number { return a + b; }",
  { fileName: "add.ts", target: "standalone" },
);
if (!result.success) throw new Error(result.errors.map(e => e.message).join("\n"));

const { instance } = await WebAssembly.instantiate(result.binary, {});
console.log(instance.exports.add(2, 3)); // 5
```

This function uses only numbers. For strings, arrays and objects, see
[the generated loader example](docs/getting-started.md#pass-strings-arrays-and-objects).

### Build the CLI from source

Standalone CLI bundle, built from a clone of this repository after `pnpm install`:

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

### Compile modes and imports in this checkout

The imports a module needs depend on the compile target:

- **`--target standalone`** (default) uses WasmGC. For this example,
  `WebAssembly.Module.imports(module)` returns an empty list.
- **`--target wasi`** uses WasmGC and [WASI Preview 1](docs/standalone-io.md) for system calls.
- **`--target linear`** stores objects in linear memory. Use `--beside-linear`
  to build both representations of a standalone program.
- **[`--native`](docs/cli.md#--native)** builds an executable via LLVM and clang.

See [the compiler guide](docs/compiler.md#compiler-path) for the differences
between the default IR path, explicit `--ir` and the frozen `--no-ir` path.

### Exact Test262 selections

The [runner](scripts/run-test262-vitest.sh) defaults to target `gc` and
compiler path `legacy`. For an IR run, select `standalone` or `linear` explicitly.
The runner normally discovers files from its category list. To include files
outside that list, pass a manifest with one canonical `test/...` path per line.

```bash
TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir TEST262_EXACT_MANIFEST_FILE=scripts/test262-es2015-11778-manifest.txt pnpm run test:262
```

Exact manifests are validated against the provisioned Test262 corpus before a
compiler build, then snapshotted so completion is checked against the original
selection. They cannot be combined with `TEST262_PATH_FILTER` or
`TEST262_PATH_FILTER_FILE`. The committed ES2015 manifest contains 11,778
original paths, including 74 `intl402` paths. Check the resulting verdicts separately.

To independently cross-check compiler compatibility with test262.fyi's
literal, unmodified harness assembler, initialize its optional data submodule
and run the separate comparison on the legacy path. The [fyi runner](scripts/run-test262-fyi.sh) rejects explicit IR selection.

```bash
git submodule update --init --checkout test262-fyi/data
TEST262_COMPILER_PATH=legacy pnpm run test:262:fyi -- --filter built-ins/Array --limit 20
```

This lane uses `test262-fyi/data/runner/read.js` to concatenate the host shim,
upstream `assert.js`, `sta.js`, metadata `includes`, and each raw test body. The
canonical `pnpm run test:262` runner and CI use the same literal-harness
contract; this optional lane cross-checks their assembly against test262.fyi's
own reader and reports its score separately. Neither verdict path uses
`wrapTest()` or a synthetic preamble. Omit the filter and limit for a full run;
use `--help` for output and target options.

## Running compiled output

WasmGC modules need a runtime with the features used by the program. For
a WASI command such as the [hello example](docs/getting-started.md#5-compile-a-complete-program),
use a compatible Wasmtime with the necessary features enabled.

```bash
wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y hello.wasm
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

See [the runtime matrix](docs/running-outside-node.md) for measured engine
versions and [Standalone I/O](docs/standalone-io.md) for standard streams and
filesystem access. A module that exports functions needs a caller to invoke them.

## Current coverage and limitations

Test262 measures the ECMAScript language. See [the IR results](STATUS.md#how-to-read-the-results)
for the compiler path, revision and measured scope. Test262 does not cover
Web APIs, Node.js behaviour or compatibility with an arbitrary npm package.
Use [real-package tests](tests/dogfood/README.md) to check those workloads.

The [CLI reference](docs/cli.md#--ir---no-ir) lists options and source patterns
that the default path cannot handle. In particular, test dynamic code such as
`eval` and `new Function` with the actual strings your program receives.
The compiler can resolve [some strings ahead of time](tests/issue-9378-texts-passed-to-eval.test.ts).
For more on types, memory and runtime helpers, see the [FAQ](docs/faq.md).

## Methodology

The project publishes its [development methodology](docs/methodology.md),
[issue plans](plan/issues/) and [architecture decisions](docs/adr/README.md).
[Contributing](CONTRIBUTING.md) explains how to set up a checkout, select
tests and submit changes.

## Testing

- [Verify a compiled example](docs/compiler.md#build-and-check-both-outputs)
  against an expected result on both backends.
- [Run scoped tests and Test262](CONTRIBUTING.md#test262) to check a language change.
- `pnpm run test:diff` compares the output of the
  [differential corpus](tests/differential/corpus/) with Node.js.
  The [runner](scripts/diff-test.ts) uses the [direct compiler by default](scripts/lib/direct-path.mjs).
  Run `JS2WASM_DEFAULT_PATH=ir pnpm run test:diff` to exercise IR.
  Use `pnpm run test:diff:triage` to group mismatches.

## Licensing

This repository is licensed under the **Apache License 2.0 with LLVM Exceptions**. See [LICENSE](./LICENSE).

- Source code in this repository is available under **Apache-2.0 WITH LLVM-exception**
- Community contributions are accepted under the contributor terms described in [CONTRIBUTING.md](./CONTRIBUTING.md)

Additional contributor workflow details, including CLA terms, are in [CONTRIBUTING.md](./CONTRIBUTING.md).

## Architecture decisions

The [decision records](docs/adr/README.md) explain the design as it evolved.
The [compiler guide](docs/compiler.md) follows the implementation on this branch.

## Further reading

- [Playground](https://js2wasm.loopdive.com/playground/)
- [Status & live numbers](./STATUS.md)
- [Roadmap](./ROADMAP.md)
- [Architecture Decisions](./docs/adr/README.md)
- [Compiler guide](docs/compiler.md)
- [Contributing](./CONTRIBUTING.md)

## Trademark disclaimer

JavaScript is a trademark or registered trademark of Oracle in the United States and other countries. This project is independent from Oracle and is not endorsed by, sponsored by, or affiliated with Oracle.
