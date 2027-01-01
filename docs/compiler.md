# A tour of the js2 compiler

Start with a function whose result you can predict. Follow it from TypeScript to
two WebAssembly binaries, then use the same steps to locate a compiler bug.
For the published package, start with [Getting started](getting-started.md).
This tour uses the source in **this checkout** so the code you read is the code
you run.

## Build and check both outputs

Run the commands from the repository root after [setting up the checkout](../CONTRIBUTING.md#development-setup).
Use a recent Node.js with WebAssembly GC and exception handling. The example uses
the local TypeScript loader and needs neither a global CLI nor an external optimizer.

```bash
mkdir -p .tmp/tour
cat > .tmp/tour/price.ts <<'EOF_TS'
export function price(unit: number, count: number): number {
  return unit * count - 2;
}
EOF_TS

node --import tsx src/cli.ts .tmp/tour/price.ts --target standalone -O0 --emit-wat --beside-linear -o .tmp/tour/out
```

The main output uses WasmGC. `--beside-linear` asks for a second module using
linear memory. This example exports a function, so the [compiler](../src/ir-option/compile.ts)
builds the program twice in one CLI invocation. A program without a bridge
can share preparation across both outputs. `-O0` skips the external optimizer,
leaving the compiler's own
transformations visible. `--emit-wat` writes the main module as WebAssembly
text. Run both binaries and check the result, including the fractional part.

```bash
node --input-type=module <<'EOF_JS'
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

for (const file of ["price.wasm", "price.linear.wasm"]) {
  const module = await WebAssembly.compile(await readFile(".tmp/tour/out/" + file));
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const { exports } = await WebAssembly.instantiate(module, {});
  assert.equal(exports.price(2.5, 3), 5.5);
  console.log(file, exports.price(2.5, 3));
}
EOF_JS
```

Both lines should end in `5.5`. Open `.tmp/tour/out/price.wat` and follow
`(export "price" ...)` to its function. The export can point at a wrapper.
Look for two `f64` parameters and an `f64` result. `f64.mul` multiplies the
arguments, then `f64.const 2` and `f64.sub` apply the discount. This example
can produce identical instructions on both backends because it allocates
nothing. To see where they diverge, follow a [record field read](#how-values-reach-memory).

## Choose the entry point

The [CLI](../src/cli.ts) calls [the public API](../src/index.ts). All four
functions below return a promise. Check `result.success` before using
`result.binary` and inspect `result.errors` even on success for warnings.
Pass `fileName` with the correct suffix when supplying JavaScript text.

| Input | Call | Who supplies the files |
| --- | --- | --- |
| One source string | `compile(source, { fileName: "main.js" })` | You |
| An in-memory project | `compileMulti(files, "./main.ts")` | You supply a map of paths to source strings including the entry |
| An entry on disk | `compileProject("src/main.ts")` | The [project resolver](../src/project-resolution.ts) follows imports |
| A file on disk | `compileFiles("src/main.ts")` | Delegates to `compileProject` |

The CLI calls `compileProject`, so it follows the imports of a file, packages
included. `compile` gets one text and reads nothing from disk: a package that
the text imports is missing there.

### Compiler path

js2 builds a typed **intermediate representation** (IR) for the
whole program. The [path selector](../src/ir-option/default-path.ts) and
[options table](../src/ir-option/options.ts) distinguish two requests.

| Request | Behaviour |
| --- | --- |
| No path option | Checks for [missing program requirements](../src/ir-option/program-needs.ts) such as an unprovided declared function or an export taking a callback. |
| `--ir` or `ir: true` | Skips that requirements check. Some unsupported exports can disappear and some code can throw when reached. Inspect diagnostics and exercise those paths. Unsupported options still fail. |

For a text dump use `--wat` or `compile(source, { emitWat: true })`
and read `result.wat`.
An older compiler wrote Wasm straight from the syntax tree. It was removed
(#8896), so `--no-ir` and `ir: false` are errors. Branch `direct-codegen`
keeps its last version.

### Output and execution

A target selects a storage backend and a runtime environment. The
[target profile](../src/target-profile.ts) keeps these choices separate.

| Request | Storage | How to run it |
| --- | --- | --- |
| `--target standalone` (default for `js2wasm` and the API) | WasmGC | Call numeric exports as above. Check imports before instantiation. |
| `--target linear` | Linear memory | Use the matching loader for data exchange. The API also supports `{ target: "linear", environment: "wasi" }` for a command. |
| `--target wasi` | WasmGC | A [WASI Preview 1](standalone-io.md) runtime supplies system calls and starts the command at `_start`. |
| [`--native`](cli.md#--native) (default for `js2`) | Linear memory | The [native builder](../src/native/build-executable.ts) uses LLVM IR and clang to build an executable. Run it as a local program with the user's permissions. |

A standalone module can still request services such as a clock, timers or random
numbers. Inspect `WebAssembly.Module.imports(module)` for the actual list.
For strings, arrays and objects, use the generated `.imports.js` loader's
`instantiateBytes` and call its returned `exports`. The [worked example](getting-started.md#pass-strings-arrays-and-objects)
shows how the bridge copies data. Keep each loader with its own binary. The
linear and WasmGC bridges handle strings differently.

### Runtime sources and tools

| Area | Compiler and runtime | Tools |
| --- | --- | --- |
| Node.js | [Node](../src/node/) contains CommonJS, guest imports, library images, type checks and workers. | [Node tools](../scripts/node/) build the library and run the pinned upstream tests. |
| WASI | [WASI](../src/wasi/) contains the command entry point, host calls, native adapters and command host. | [WASI tools](../scripts/wasi/) run the compatibility suite and provide the Node bindings for WASI commands. |
| Component Model | [Component Model](../src/component-model/) contains WIT generation, component encoding, Preview 3 and the JSPI bridge. | [Component tools](../scripts/component-model/) locate jco and adapt Preview 1 commands for Preview 2 or 3. |

To verify the Node library from the repository root, run
`node scripts/node/tests/fetch.mjs` followed by
`node --import tsx scripts/node/build-library.mts --check`.
The loader still uses virtual names such as `wasi/process/output`.
[Library source lookup](../scripts/node/lib/lib-source.mts) resolves these
to the corresponding files in [scripts/wasi/node](../scripts/wasi/node/).

## Follow one compile

1. **Check the request and source.** [compileOnIrPath](../src/ir-option/compile.ts)
   applies definitions, checks the input files, determines what their exports
   can carry, and builds the [JavaScript form](../src/ir-option/javascript-program.ts)
   of the program. It adds any required bridge and requests
   `prepared-program-required`. Locations are mapped back to the original files.
2. **Build typed IR.** The [program driver](../src/compiler/ir-program-driver.ts)
   calls [prepareWholeIrProgram](../src/ir/prepared-program/program-preparation.ts).
   [Source preparation](../src/ir/prepared-program/program-source.ts) collects
   the program units and lowers them to IR. Read the
   [instruction definitions](../src/ir/core/nodes.ts) alongside the
   [value types](../src/ir/core/types.ts). Control flow can contain nested
   instruction lists, so a walk over the top level alone misses operations.
3. **Prepare the program.** [prepareTypedIrProgram](../src/ir/prepared-program/program-prepare-ir.ts)
   computes calling conventions, prepares async functions and runs the
   [optimization passes](../src/ir/prepared-program/program-middleend-ir.ts).
   These include range analysis, inlining and escape analysis. Preparation
   recomputes the runtime functions and signatures needed by the transformed
   program. The result is a snapshot called a *Prepared program*.
4. **Accept and emit.** [emitPreparedProgram](../src/compiler/prepared-emission.ts)
   asks the [consumer](../src/ir/prepared-program/program-consumer.ts) to
   accept that snapshot. Preparation or acceptance can decline unsupported
   input. After acceptance the emitter consumes the token once. With
   [Prepared validation](../src/shared/contracts/prepared-validation.ts)
   enabled it also verifies the module layout. Vitest enables these checks
   by default. Set `JS2WASM_VALIDATE_PREPARED=1` to reproduce them in the CLI.
   A broken invariant here is a compiler defect. Preserve the failure
   and fix the producer or boundary that caused it.
5. **Choose the storage representation.** [lowerPreparedProgram](../src/compiler/prepared-lowering.ts)
   runs whole-program transformations on neutral operations and applies the
   selected backend. A command receives its [WASI entry point](../src/wasi/platform/command-module.ts).
6. **Encode and check.** The [binary emitter](../src/emit/binary.ts) writes
   WebAssembly. [Optimization](../src/optimize.ts) can change the final bytes
   after WAT generation. The CLI requests `-O3` by default, while the API leaves
   external optimization off by default. The CLI [validates](../src/compiler/validation.ts)
   the final binary before writing it. A valid module can still compute a wrong answer.

## How values reach memory

Three different questions arise even for a small expression like `p.price + 1`.

- **What can JavaScript observe?** A numeric value gives addition and a string
  can give concatenation. A getter can change another field or throw. A
  TypeScript annotation alone proves none of these behaviours. Test a numeric
  input and a string input at an internal call site. Export types also define
  a boundary with the caller, so calling a raw Wasm export with a string tests
  a different conversion.
- **What can this operation assume?** A known layout can locate a field, but
  it does not prove that the value stayed constant across a call. Track the
  descriptor, value and possible aliases. After a call that can mutate the
  object, recheck invalidated assumptions. A failed guard must continue at
  the first operation still due, without running a getter twice.
- **How does the backend store it?** For a proven direct field access, the
  [neutral operation](architecture/neutral-object-operations.md) `record.get`
  becomes a [WasmGC](../src/wasm/physical/neutral-to-gc.ts) `struct.get` or a
  [linear-memory](../src/backend/linear/object-lowering.ts) field load. The
  latter can reuse a value already kept in a local.
  Dynamic addition has a [separate implementation](../src/ir/program/dynamic-addition.ts).
  When changing a value's representation, check the [calling convention](../src/ir/prepared-program/program-abi-contracts.ts),
  callers, wrappers and storage together.

## Diagnose and test a change

```bash
node --import tsx src/cli.ts explain .tmp/tour/price.ts -O0 --json
npm test -- tests/issue-9177-ir-path-default.test.ts -t 'compiles a request that names no path'
npm test -- tests/issue-9824-beside-linear-option.test.ts
```

The first command reports the backend, environment and imports. For this
example, expect `target.backend` to be `wasmgc` and `hostImports.total` to be
zero. Under `performance.types`, the multiplication and subtraction count as
two proven operations. These are static counts. For time spent in a real
workload, use [a CPU profile](cli.md#--cpu-profile-file).

| Symptom | First check |
| --- | --- |
| No binary | Read the earliest source diagnostic. Reproduce with the same path, files, options and target. |
| Module refuses to load | Separate Wasm validation from instantiation. List imports and check [engine support](running-outside-node.md). |
| One backend returns the wrong result | Compare the neutral operation and the two physical lowerings, including signedness and object layout. |
| Both return the wrong result | Compare against running the same JavaScript. Reduce to one operation and check side effects as well as the returned value. |
| Only optimized output fails | Compare `-O0` and the failing level on the same input. Save both binaries and note which optimizer ran. |

The [routing tests](../tests/issue-9177-ir-path-default.test.ts) show how a
request with `ir: true` differs from one without. [The two-backend tests](../tests/issue-9824-beside-linear-option.test.ts)
show how to compare a combined build with separate compiles.

For ECMAScript changes, use [the Test262 instructions](../CONTRIBUTING.md#test262)
and record the exact paths, compiler path and verdicts. For performance work,
compare observable output first, then report compilation, startup, warm execution,
memory and artifact size separately. A smaller binary is useful even when
execution time stays the same.

The [compiler engineering review](reviews/compiler-engineering-review.md) examines current design risks and priorities.
