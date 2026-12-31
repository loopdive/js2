# Compiler engineering review

Reviewed on 27 December 2026 at [69bdfd2016d41](https://github.com/loopdive/js2/tree/69bdfd2016d41fcab90b4f64038c089b0de3fd45). All source links below refer to that tree.

**Fix source identity first.** A public call asking for `entry.ts` can silently execute the function in `entry.js`. Both backends produce valid modules and report success. The next three repairs concern observable values at language boundaries. They belong in the common code that loses information before a backend or caller can recover it.

| Order | What to change | Evidence and impact |
| --- | --- | --- |
| 1 | [Keep source identities distinct](#1-source-identity-after-type-erasure) | Reproduced on both targets with the default API and explicit IR. Object insertion order selects different executable code. |
| 2 | [Preserve signed zero in C](#2-c-initializers-lose-the-sign-of-zero) | A WASI command returns 1 where clang for wasm32 emits 7. |
| 3 | [Preserve JavaScript argument count](#3-explicit-undefined-at-the-call-boundary) and [array holes](#4-array-presence-and-array-values) | Reproduced in both directions of the array bridge and at wrapped call entry. These affect ordinary JavaScript observations. |
| 4 | [Bound promise bookkeeping](#5-promise-polling-and-retained-handles) | 64 pending promises caused 4,096 status reads on each target. Handles for temporary inputs stayed in the retained prefix. |
| 5 | [Distinguish missing measurements](#6-when-a-speed-comparison-is-missing) and [correct stale tests](#7-tests-that-disagree-with-the-product) | A missing comparison gets an `ok` verdict. Two test suites contain checks that conflict with current support. |
| In parallel | [Protect execution and publishing boundaries](#security-and-resource-boundaries) | Design review and hardening proposals. No incident or exploit claim. |
| After these repairs | [Measure where facts are lost](#where-to-invest-optimization-work) and [split concentrated logic](#readability-and-ownership) | Bounded experiments with explicit acceptance criteria. No projected speedup. |

## Scope and evidence

I inventoried the pinned Git tree and searched the production, test, build and workflow trees by symbol and behavior. I followed selected paths from their public entry to emitted code, inspected their tests and ran small local value comparisons. Manual inspection covered a sample of the tree. It does not certify every path or count tests as passed just because their files exist.

The inventory uses `git ls-tree -r --name-only 69bdfd2016d41`. It counts **22,727 tracked entries**, including documentation, data and submodule references. Source line counts below are LF bytes in tracked TypeScript files, including comments and generated code. The subtotals under `src/` overlap the first row.

| Area | Measured scope | Review focus |
| --- | --- | --- |
| `src/` | 4,017 TypeScript files, 1,242,784 lines, 197 files of at least 1,000 lines | API, project resolution, checker, compiler, host contracts, program preparation, emission, runtime |
| `src/ir/` | 1,183 TypeScript files, 248,030 lines | AST lowering, representation, allocation identity, effects, proof checks, optimization, acceptance |
| `src/frontend/`, `src/compiler/` | 148 and 72 TypeScript files | Typed programs, shared compilation, early errors, startup |
| `src/backend/`, `src/runtime/`, `src/stdlib/` | 281, 377 and 227 TypeScript files | WasmGC, Linear, services, bridges, library support |
| `src/codegen/` | 1,183 TypeScript files, 622,285 lines | Historical path and shared dependencies. Directory size alone says nothing about reachability. |
| `tests/` | 7,805 entries, including 6,463 root-level `*.test.ts` files, 5,791 of those named `issue-*` | Vitest routing, value checks, differential and equivalence testing, Test262, dogfood workloads |
| `scripts/`, `.github/workflows/`, `benchmarks/`, `bench/` | 692, 39, 115 and 4 entries | Change selection, conformance, performance verdicts, publishing |
| `packages/`, `website/`, `examples/`, `spec-compliance/` | 6, 236, 110 and 84 entries | Distribution, playground, embedding and evidence. The last directory contains reference material. |

For local checks I loaded TypeScript source via `node --import tsx` with Node 24.4.1. Modules using `try_table` needed `--experimental-wasm-exnref` on this installation. The initial unflagged bridge compile failed validation on opcode `0x1f`. I reran with the flag and executed the exports. I also ran the two JavaScript snippets below against the locally built package. The counts below come from this review unless a companion run is identified. They are small controlled checks, separate from CI baselines.

## Reproduced findings

To reproduce the JavaScript examples in sections 1 and 3, use a checkout at the pinned revision with its dependencies installed. Run `pnpm run build` first so the package imports resolve to that checkout. Save each example in its own `.mjs` file under the repository’s `.tmp/` directory and run it with `node --experimental-wasm-exnref .tmp/example.mjs` on Node 24.4.1. The C check uses the internal frontend and the WASI runner pattern in the linked C tests.

### 1. Source identity after type erasure

**High impact, high confidence.** [The package dispatcher](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/index.ts#L1294-L1309) sends ordinary requests to the Prepared path by default. [`compileOnIrPath`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir-option/compile.ts#L343-L375) checks and discovers exports in the original graph. [`javaScriptProgram`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir-option/javascript-program.ts#L80-L116) then writes into an object keyed by the renamed file. [`javaScriptName`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir-option/javascript-program.ts#L13-L24) maps both `entry.ts` and `entry.js` to `entry.js`. The checker can therefore infer an export signature from one implementation while the compiler emits the other. [`stripResolutions`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir-option/javascript-program.ts#L66-L78) also rewrites importer, specifier and target keys.

```js
import { compileMulti } from "@loopdive/js2";

const files = {
  "entry.ts": "export function f(): number { return 11; }",
  "entry.js": "export function f() { return 22; }",
};
const result = await compileMulti(files, "entry.ts", { target: "standalone" });
const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
console.log(instance.exports.f()); // 22
```

| With `entry.ts` selected | WasmGC standalone | Linear |
| --- | --- | --- |
| Typed file only | 11 | 11 |
| Typed file first, same-stem JS second | **22** | **22** |
| JS first, same typed file second | 11 | 11 |
| JS renamed to `another.js` | 11 | 11 |

All 16 compiles across the four rows, two targets and two settings (omitted `ir` and `ir: true`) succeeded without diagnostics. A companion test reproduced the ordering effect with typed entries in `.tsx` and `.mts` paired with `.js` and `.mjs` respectively. The observed scope is the in-memory API. Whether disk resolution supplies both files depends on [the project graph](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/project-resolution.ts#L14-L39).

**Repair.** Before emitting text, make one map from original module identity to a unique internal name. Use it for output, entry, relative imports, resolution edges, bridge construction and source positions. As a smaller initial fix, diagnose two distinct inputs mapping to one normalized output, naming both files, before writing or claiming anything. Do not select a winner by sorting or silently dropping a file. Preserve valid mixed-language graphs where both are needed.

**Acceptance.** Permute inputs and select each possible entry. Check distinct return values through the appropriate wrapper, both imports from a third module, live bindings, distinct diagnostics and original `sourcesContent`. Until unique names work, require an identical explicit refusal with no binary for either order. Include a same-basename pair in different directories as a positive control.

### 2. C initializers lose the sign of zero

**High confidence, narrower impact.** The [C frontend contract](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/frontend/c/README.md#L33-L40) uses clang with wrapping signed arithmetic and disabled floating-point contraction. [`binary`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/frontend/c/constants.ts#L72-L82) converts both floating operands to text and back before arithmetic. Stringifying `-0` yields `"0"`. [Static data emission](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/frontend/c/static-data.ts#L67-L84) then faithfully stores the wrong value. Unary negation alone keeps the sign.

```c
static double a = -0.0;
static double b = -0.0 * 1.0;
static double c = 1.0 * -0.0;
static double d = +0.0;
static int neg(double *v) { return ((unsigned char *)v)[7] >> 7; }
int main(void) {
  return neg(&a) + 2 * neg(&b) + 4 * neg(&c) + 8 * neg(&d);
}
```

On little-endian wasm32 the bit mask reads the sign of each double. [`compileC`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/compiler/c-program.ts#L13-L16) followed by Node WASI Preview 1 returned **1**. Apple clang 21.0.0 with `-target wasm32-wasi -O2 -fwrapv -ffp-contract=off -S -emit-llvm` produced `ret i32 7`. The clang result comes from its emitted LLVM text. I did not run a second WASI engine.

**Repair and acceptance.** Use numeric conversion directly after the usual C conversions, passing numbers through unchanged. Audit the same evaluator's truth conversions for C scalar rules before further sharing with JavaScript. Extend [the operator tests](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/tests/issue-9535-c-frontend.test.ts#L76-L101) with positive and negative zeros in both operand positions for `float` and `double`. Compare initialized bytes with values computed from parameters. Keep the four independent sign bits so an implementation which loses every sign fails too.

### 3. Explicit undefined at the call boundary

**High confidence about behavior.** [`passedCount`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/runtime/value-bridge.ts#L45-L49) deliberately removes trailing `undefined` values. [The general wrapper](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/runtime/value-bridge.ts#L107-L121) forwards that shortened count, whereas its rest array comes from the actual argument slice. [The scalar wrapper](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/runtime/value-bridge.ts#L137-L151) also uses that helper to recognize omitted optional parameters. One convention is doing two jobs.

This module script reproduces the argument check with [`wrapCompiledExports` as in the API tests](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/tests/issue-8980-ir-option.test.ts#L9-L17).

```js
import { compile } from "@loopdive/js2";
import { wrapCompiledExports } from "@loopdive/js2/runtime";

const source = `
export function count(a, b) { return arguments.length; }
export function rest(...args) { return args.length; }
export function seen() { return count(1, undefined); }
export function has(x) { return 1 in x; }
export function inside() { return 1 in [1, , 3]; }
export function id(x) { return x; }
export function sparse() { return [1, , 3]; }
`;
for (const target of ["standalone", "linear"]) {
  const r = await compile(source, { fileName: "entry.js", ir: true, target });
  const { instance } = await WebAssembly.instantiate(r.binary, r.importObject);
  const api = wrapCompiledExports(r, instance);
  console.log(target, api.count(1, undefined), api.seen(), api.rest(1, undefined));
  console.log(api.has([1, , 3]), api.has([1, undefined, 3]), api.inside());
  console.log(Object.keys(api.sparse()), Object.keys(api.id([1, , 3])));
}
```

Both backends returned **1** for wrapped `count(1, undefined)` and **2** for `seen()` and `rest(1, undefined)`. The controls `count(1)` and `count(1, 2)` returned 1 and 2. The [existing argument-count test](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/tests/issue-8932-value-bridge.test.ts#L187-L201) covers missing and excess arguments. It does not distinguish the last supplied value in this example.

**Repair and acceptance.** Carry actual arity separately from optional scalar conversion. An untyped function must observe the original count. For typed APIs document any intentional narrower contract and handle defaults independently. Compare `arguments.length`, index presence, rest arrays, side effects in defaults and the returned value for missing, explicit leading, middle and trailing `undefined` and extra arguments. Include calls made inside the module and from JavaScript.

### 4. Array presence and array values

**High confidence, both directions.** [Input conversion](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/runtime/value-bridge.ts#L175-L184) pushes the result of reading every index. [The generated list helper](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/value-bridge-helpers.ts#L155-L165) uses `Array.from`, and [the return path](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/runtime/value-bridge.ts#L252-L261) reconstructs a dense array. The implementation is consistent with copying a sequence of values. It cannot preserve a sparse JavaScript array's set of properties.

For the same wrapped module on each backend, `has(x) { return 1 in x; }` answered true for **both** `[1, , 3]` and `[1, undefined, 3]`. Testing the literal hole inside Wasm returned false (raw 0). Both a returned literal `[1, , 3]` and a sparse input returned by identity had keys `["0", "1", "2"]` instead of `["0", "2"]`. A JSON-only assertion misses this distinction.

**Repair and acceptance.** Retain the fast path for dense arrays. For ordinary sparse arrays transfer length and present own indices, allocating the destination and recording identity before recursion. Define separately how to copy named properties, inherited indices and getters. Check `Object.keys`, `in`, callback counts under `forEach`, trailing holes, cycles and shared elements. [The structured clone tests](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/tests/issue-9703.test.ts#L9-L15) already demonstrate how to observe presence inside the program. Extend that observation across its boundary.

### 5. Promise polling and retained handles

**High confidence for operation counts and retained handle indices.** In [`checkpoint` and `settle`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/runtime/value-bridge.ts#L334-L361), every call while a promise is pending queues another microtask. Each microtask polls all unresolved promises. Finally, `waiting.includes(entry)` searches the old list again for each remaining entry. The [release operation](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/runtime/value-bridge.ts#L326-L332) also builds an array of all remaining indices and spreads them into `Math.max`.

I compiled `export function pending(x) { return new Promise(function () {}); }` as JavaScript. For each row I instantiated a fresh module, wrapped a copy of its export table through [`splitValueBridge`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/runtime/value-bridge.ts#L370-L390) and forwarded `__js2b_watch_done` and `__js2b_release` through counters to the real Wasm functions. I called the wrapper synchronously with `{ data: [i, i + 1, i + 2] }`, checked that each result was a Promise, then yielded once with `await Promise.resolve()`. The control returned `Promise.resolve(1)` from the same API. Each backend gave these counts independently.

| Calls in one turn | Pending status reads | Control status reads | Last retained prefix, pending | Last retained prefix, control |
| ---: | ---: | ---: | ---: | ---: |
| 4 | 16 | 4 | 32 | 0 |
| 8 | 64 | 8 | 64 | 0 |
| 16 | 256 | 16 | 128 | 0 |
| 32 | 1,024 | 32 | 256 | 0 |
| 64 | 4,096 | 64 | 512 | 0 |

For this workload the bridge performs quadratic status polling. The nested membership scans can add cubic work across the queued tasks when the same promises stay pending. That complexity follows from the code. I did not time those scans. [The generated handle table](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/value-bridge-handles.ts#L43-L65) and [its truncation logic](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/value-bridge-handles.ts#L121-L141) keep everything below the last pending state, including unrelated input values. The last two columns measure slots. Measuring heap bytes needs a separate profile. The table can shrink once the promises settle. This experiment does not establish a permanent leak.

**Repair in two steps.** First, coalesce just the host polling task while preserving each required guest job checkpoint. Track newly registered promises explicitly, scan the highest retained index without allocating an array, and keep the existing outermost-call cleanup in `finally`. Then give pending states separate storage with stable identities so that temporary input handles can be released independently. A change to this lifecycle must also respect Linear's [call boundaries](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/shared/contracts/value-bridge-abi.ts#L9-L17).

**Acceptance.** For the pending fixture, require one polling pass per scheduled batch with linear status reads and retain only state required by live watchers. Test out-of-order resolution, rejection, nested promises discovered while converting results, reentrant exports, and a call that throws. Compare visible microtask order with the current API. Track active handles, live bytes after collection and Linear memory pages separately. Count a second wave after settlement to check that storage is reusable.

### 6. When a speed comparison is missing

**Verified reporting ambiguity, high confidence.** [The queue invokes `check:speed`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/.github/workflows/ci.yml#L242-L253) against the merge candidate’s first parent (`HEAD^1`) when the speed lane runs. [`compare`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/benchmarks/speed-guard/run.mjs#L96-L113) returns a note when the base fails to compile or run, and another note for identical Wasm. [`judge`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/benchmarks/speed-guard/verdict.mjs#L15-L33) returns `ok` for both. [The main loop](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/benchmarks/speed-guard/run.mjs#L126-L154) also accepts an empty selection because only failed rows affect the exit code.

I invoked the real `report` with synthetic results and no allowances. A missing comparison and equal bytes both printed `ok`. A broken head and two `[1, 2]` timing pairs both printed `failed`. This checks the verdict function independently of any particular CI run. The reason is visible to a human. An automated consumer counting successful rows cannot tell how many comparisons happened.

**Repair and acceptance.** Return distinct states for timed, byte-identical, unavailable, regressed, broken and explicitly allowed cases. Reject unknown `--only` names and empty selections. Print expected and actual names, with separate totals for equal artifacts, comparable timings and unavailable inputs. Retry infrastructure failures and report an inconclusive result if no required comparison or equality proof survives. Keep a deliberate policy for an unavailable base so it does not get blamed on the head. Test all-unavailable, identical-only, partial Octane availability, invalid numeric samples and a known slowdown.

**What the timing does show.** [The harness](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/benchmarks/speed-guard/time.mjs#L27-L42) alternates builds and retains their best times. [The verdict](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/benchmarks/speed-guard/verdict.mjs#L5-L26) compares independent minima over two to six rounds, with a threshold strictly above 1.25. That is a coarse regression alarm. Use per-round paired differences, order reversal, identical-build controls and uncertainty for smaller performance decisions.

### 7. Tests that disagree with the product

**High confidence about two stale expectations.** The accompanying documentation review ran the prebuilt suites for [CLI behavior](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/tests/issue-6794-cli.test.ts#L217-L235) and [default IR selection](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/tests/issue-9177-ir-path-default.test.ts#L104-L143). I inspected the logs and matched their failures to the pinned source. These are scoped observations from another reviewer, without a historical baseline comparison.

- The CLI suite had 2 failures in 12 tests. Its flag check searches for quoted literals, while [the parser](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/cli.ts#L383-L392) accepts `--native-webgpu` with a regular expression. The companion CLI invocation produced the expected missing-directory diagnostic. Replace the source-text check with data-driven parsing tests for separated and equals forms, including missing values and unknown options. A second check expected at least two dropped imports and saw one. Establish which imports the fixture actually requires before changing that assertion.
- The default-path suite reported 4 assertion failures in 50 tests. The same Node 25 run also reported an unhandled Vitest worker timeout in `onTaskUpdate`. Repeat it in isolation to obtain a clean runner result. Three expect a refusal and [one expects an extra diagnostic](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/tests/issue-9177-ir-path-default.test.ts#L173-L192) for `structuredClone`. [The compiler supplies this library](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/compiler/web-library.ts#L29-L39) and [the implementation installs the global](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/stdlib/web/structured-clone.ts#L121-L130). In a companion default-path check, the three access forms each cloned `{ x: [7] }`. After setting the copies’ elements to 1, 2 and 3, both targets returned the expected combined value 7123. Retain the diagnostic tests with a declaration the compiler still refuses. Add successful execution through direct name, `globalThis` and cast access, checking cloned data and identity. Successful compilation by itself cannot establish those semantics.

[Vitest](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/vitest.config.ts#L115-L123) selects the historical direct compiler and enables extra Prepared validation by default. [The public path selector](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir-option/default-path.ts#L10-L22) defaults to IR. [The default-path test](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/tests/issue-9177-ir-path-default.test.ts#L9-L31) explicitly removes that override. This separation preserves historical coverage. It also makes an unqualified new API test ambiguous. [Changed-root selection](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/scripts/hooks/changed-root-tests.sh#L91-L107) is based on test file changes, so an unchanged test can outlive a feature change. [The broader suite](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/.github/workflows/root-suite.yml#L2-L35) also tracks known failures by file.

Add a small named public API suite run with the actual default environment, explicit IR, both backends and validation on and off. Check values and diagnostics for mixed module identities, argument counts and sparse arrays. Run the signed-zero regression separately through `compileC` and WASI. Keep the existing direct controls and byte comparisons. Route changes to public options, library registrations, value transport and CLI parsing to those tests even when the tests did not change.

## Compiler contracts that should survive the repairs

### From source to executable values

**Source graph and admission.** [The CLI and public options](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir-option/options.ts#L25-L65) distinguish forwarded options, unsupported requests and options with no effect. [`compileOnIrPath`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir-option/compile.ts#L320-L375) separates unsupported requests from missing facilities in the program itself. Explicit `ir: true` tolerates some program gaps that the default path diagnoses. A test of one setting does not cover the other. The [request for a whole Prepared program](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir-option/compile.ts#L390-L410) goes through a [production entry under `src/test262`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/test262/test262-prepared-entry.ts#L156-L205). A migration dashboard should count this path separately from an ordinary compile that happened to use IR for some functions.

**Value representation.** [`lowerPreparedOrdinaryPropertyRead`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/from-ast.ts#L4920-L4951) shows why a representation decision must cover the entire use. It supplies the receiver to ordinary Get, then selects a callable, Boolean or numeric result. A physical word may carry a Boolean, a bit pattern or a signed integer. [MachineCode](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/frontend/machine-code.ts#L8-L19) explicitly maps bit operations away from the IR Boolean operators. [The range domain](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/analysis/integer-range.ts#L5-L37) tracks possible NaN separately. [Division proofs](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/analysis/operator-ranges.ts#L35-L54) require a positive divisor and account for negative zero. Preserve those distinctions through slots, actual parameters, return values and wrappers. A disagreement with historical inference is a reason to compare observable semantics.

**Optimization.** [Program preparation](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/prepared-program/program-prepare-ir.ts#L62-L125) computes callable requirements again after optimization. [The middle end](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/prepared-program/program-middleend-ir.ts#L113-L193) folds constants, inlines, specializes callbacks and records, derives versions with ownership, infers ranges and rewrites arithmetic and loops. [Function stages](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/prepared-program/function-passes.ts#L53-L117) verify finished functions and optionally check intermediate allocation provenance. [Cleanup](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/passes/clean-up.ts#L25-L65) has a ten-round limit. It would be useful to expose how often it stops at that limit by pass and workload before raising it.

**Effects and reordering.** [`effectsConflict`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/analysis/effects.ts#L396-L412) considers writes, slots, control flow and throws. [Global value numbering](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/passes/gvn-core.ts#L166-L222) reuses expressions within dominance and nested scopes, invalidates memory at joins, accounts for writes inside loops and suppresses read reuse on suspension. [MemoryVersions](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/passes/memory-versions.ts#L15-L56) can invalidate one memory kind or all of them. A new optimization should use these rules and [schedule verification](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/analysis/effects.ts#L457-L485) when deciding whether a computation can move. A getter can return the same function and still mutate the receiver.

**Acceptance and emission.** [`acceptPreparedIrProgram`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/prepared-program/program-consumer.ts#L320-L389) selects the backend's runtime projection and checks that unit calls and closure captures have bodies there. The `"wasmgc"` legality argument at this point concerns the common neutral lowering. [Emission is single-use](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/prepared-program/program-consumer.ts#L513-L537). [The emission driver](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/compiler/prepared-emission.ts#L14-L33) keeps unsupported results separate from compiler invariants and calls [conditional structural validation](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/program/prepared-validator.ts#L25-L32). Keep expected refusals before acceptance and keep invariant failures fatal. Test missing projections, dangling captures, second emissions and signature disagreement independently of Wasm validation.

**Physical lowering.** [`lowerToLinearMemory`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/backend/linear/module-lowering.ts#L55-L79) passes through programs without object operations and checks the input shape for programs with them. [The Linear collector](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/backend/linear/collector.ts#L3-L48) distinguishes a collection before a host call from moving the part of the heap allocated since a loop began. [Space for copying](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/backend/linear/collector.ts#L218-L246) is another memory cost. Test a host-retained object, an old-to-new reference, callbacks and weak references across repeated collections. Check identity and final values as well as pages grown. Do not equate reserved pages, allocated bytes, retained objects and process RSS.

### Independent numeric and effect controls

I compiled one TypeScript module with 15 numeric exports and compared against the corresponding JavaScript bodies using `Object.is`. Inputs were 0, 1, −1, 3, −3, NaN and 2³¹. The functions included four `typeof` and missing-name cases, side-effecting getters, a closure write, repeated reads, a changed descriptor, three-argument minima and maxima, reciprocals exposing signed zero after truncation, remainder and multiplication, and a loop with `break` through `finally`. The unresolved names and an unused comma operand generated expected checker diagnostics. Both modules executed.

| Run | WasmGC | Linear |
| --- | ---: | ---: |
| Ordinary explicit IR | 105/105 | 105/105 |
| Prepared validation and `JS2WASM_IR_CHECK_PROOFS=1` | 105/105 | 105/105 |

[Proof checking](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/passes/check-proofs.ts#L2-L10) substitutes computations with checks for narrowing. [The checked pipeline](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/prepared-program/program-middleend-ir.ts#L176-L193) also skips the integer division rewrite and widening. Running both matters. These results establish agreement for **420 comparisons**. There is no claim that every possible rewrite fired.

The [typed Python frontend](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/compiler/python-program.ts#L17-L25) reaches [shared program preparation](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/compiler/source-program.ts#L21-L42). I ran six functions for integer and float floor division and remainder and float `min` and `max`. The nine left input positions were −(2⁵³ − 1), −7, −3, −1, −0, +0, 1, 7 and 2⁵³ − 1. The eight right positions were ±7, ±2, ±1 and both zeros. I omitted zero divisors and converted inputs explicitly to their annotated types on both sides. Integer conversion merges the zeros, so some rows repeat. Both targets matched **360/360** comparisons each against CPython 3.14.7, including signed float remainder. An initial reference run passed Python integers to annotated float parameters and incorrectly expected positive zero for nine rows. Correcting the reference type resolved those discrepancies. The [documented reference](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/frontend/python/README.md#L27-L43) is 3.13, which this check does not qualify.

For Rust I traced [the MIR input and machine model](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/frontend/rust/README.md#L5-L39), [overflow and saturation](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/frontend/rust/integers.ts#L27-L91) and the shared machine operators. The typed input is downstream of rustc. Before changing the shared arithmetic, compare narrow sign extension, full-width products, saturation and panic behavior with the same toolchain's wasm32 output. I did not run rustc or its driver.

## Security and resource boundaries

These are defensive design observations about trust and resource ownership. No hostile workloads, exploitation tests, external services or live permission changes were used.

### Compilation, storage and execution

1. **Treat compilation as a separate resource domain.** [The optimizer](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/compiler/prepared-lowering.ts#L126-L161) may instantiate generated Wasm to precompute startup. It defers commands and traps host services during evaluation. Both [WasmGC](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/backend/wasmgc/startup/evaluated-startup.ts#L24-L41) and [Linear](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/backend/linear/evaluated-startup.ts#L72-L80) use [step accounting](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/wasm/physical/started-module.ts#L20-L50), including costs for bulk operations. Linear sets the trial memory maximum to the greater of the initial minimum and 4,096 pages. That protects one phase. A service still needs source, dependency, generated IR, output, process-memory and wall-time budgets across resolution, parsing, optimization, toolchain invocation and execution. Put cancellation under a supervisor that can stop a busy worker. Return a distinct resource-limit diagnostic, discard incomplete outputs, then run a small positive control in a fresh worker.
2. **Make trust in caches explicit.** [The CLI cache](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/cli-cache-directory.ts#L14-L55) separates compiler builds by content and publishes via temporary files and rename. [Function stages](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/function-objects/function-stage.ts#L52-L83) can replay stored answers in production and recompute them in validation mode. The cache directory therefore belongs to the compiler trust domain. For a build service, separate writable stores by trust level, bound total bytes and age, and report misses, read errors and write errors separately. Check cold, warm and interrupted builds for equal bytes, diagnostics and allocation ownership. Preserve the existing fallback to recomputation.
3. **Review authority at the final artifact.** [Host inventory](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/host-import-policy.ts#L441-L482) covers functions, globals, tables, memory and tags. [The embedder](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/runtime/platform/embedder/host-services.ts#L253-L292) wires requested services. [Isolated compilation](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/isolate/index.ts#L96-L113) checks the returned linked bytes with [`checkContainment`](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/link/containment.ts#L32-L61), a good pattern for release and embedding tests. Compare actual final import kinds, names and signatures against the selected target and approved dependencies after optimization and linking. Require an explicit decision for an unknown capability. Keep a no-service control, a declared-service control and a deliberate contract mismatch in tests.
4. **Separate deployment modes.** [Time hiding](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir-option/compile.ts#L186-L200) checks declared host intents and [the documented limits](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/docs/untrusted-code.md#L27-L51) cover residual timing and resource concerns. Keep secrets outside the process that runs untrusted code. Supply only required WASI preopens, environment and streams. [Native output](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/docs/cli.md#L423-L427) uses the caller's file authority through [a native runtime](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/native/wasi-c.ts#L109-L159). Give that process its own OS-level restrictions. The two execution modes need separate deployment instructions and tests for granted resources.
5. **Keep the editor responsive.** [The playground](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/website/playground/main.ts#L4091-L4142) directly awaits [compilation](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/website/playground/program.ts#L81-L89) and then parses Wasm, constructs hex and ASCII strings for the full binary and copies its bytes. The compile timer stops before that work. This is a responsiveness and peak-memory risk inferred from the code. Give compiler work a cancellable worker, render hex on demand, associate replies with an editor revision and track time to usable output. Test cancellation, edits during compilation and recovery after a diagnostic. The [native messaging stress runner](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/examples/native-messaging/stress-memory.mjs#L22-L42) already illustrates separate time, memory and message budgets.

### CI and release provenance

[The release workflow](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/.github/workflows/publish-npm.yml#L26-L80) checks version agreement across the tag, package and proxy dependency. It uses [a frozen install and npm provenance](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/.github/workflows/publish-npm.yml#L105-L124). The [unscoped package](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/packages/js2wasm/index.js#L1-L3) delegates to the canonical package, so version agreement matters. [GitHub release publication](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/.github/workflows/publish-npm.yml#L216-L229) deliberately depends on successful version verification even when an independent registry job fails. Track actual registry results alongside the release so consumers can tell which artifacts are available.

A line-oriented inventory of the 39 workflow files found **211** plain `uses:` references containing `@` across **37** files, **0** ending in a full 40-hex commit ID. This counts occurrences, including repeats. It does not evaluate live permissions, organization-level restrictions or the contents of actions. [The publishing jobs](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/.github/workflows/publish-npm.yml#L81-L124) use version tags, install `npm@latest` and inherit a workflow-level OIDC permission. [JSR publication](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/.github/workflows/publish-npm.yml#L181-L205) runs `npx jsr publish`.

Start with publishing. Pin external actions to reviewed immutable revisions and record the human-readable release beside each. Pin the publishing tools, scope identity-token issuance to jobs that publish, and record the exact tarball digest and tool versions in the build output. Exercise package and proxy imports from packed files, run both CLIs, and verify dry runs and version mismatches perform no upload. Preserve independent retries for registries.

## Where to invest optimization work

**Extend the existing analyses where a measured opportunity survives.** [ProgramRanges](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/analysis/program-ranges.ts#L3-L78) already propagates information between known callers and callees, globals and buffers. It bounds how far it follows smaller ranges and excludes host-visible storage where needed. [Local reference facts](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/backend/wasmgc/program/local-reference-facts.ts#L75-L101) already distinguish an overwritten mutable cell from a previously loaded value and carry one field level across a call. [Receiver forwarding](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/backend/wasmgc/program/fused-property-read.ts#L374-L409) and [guarded and profiled inlining](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/backend/wasmgc/program/fused-property-read.ts#L504-L522) also exist downstream. Duplicating these mechanisms in a second optimizer would make their assumptions harder to reconcile.

A useful experiment is to count where a fact becomes unknown in the common IR and where the backend proves it again. Start with one parser chain inside token handling and one in construction of syntax nodes. The earlier Acorn profiles supplied to this review suggest `finishToken → updateContext` and `startNode → Node → finishNodeAt`. They concern different builds. I have no new timing for the reviewed commit.

1. Record each candidate's source site, receiver identity, field, reason for invalidation, guard outcome and generic helper count. A stable layout is evidence about position. Separately establish own data versus accessor, prototype resolution, value, and call target.
2. Summarize writes for known, non-escaping receivers. If a method writes only `pos`, retain facts for `input` only with evidence that the operations cannot invoke user code or redirect the lookup. Join facts conservatively across branches and recursive calls. Invalidate affected facts after aliasing stores, getters, unknown callbacks or suspension. Bound summary size, clone count and analysis iterations. Fall back to the existing general path on uncertainty.
3. Test a method getter returning the expected function after changing a field, a prototype change, deletion, recursion and a throwing getter. Count visible effects and check argument order. A failed guard must continue at the first unexecuted operation, including when the receiver or arguments have already been evaluated.
4. Compare baseline, fact propagation alone, selective inlining alone, and both together followed by range and effect analysis. Measure separate WasmGC and Linear builds and the combined request. [The shared middle end](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/prepared-program/program-middleend-ir.ts#L62-L75) makes some choices conditional on a single runtime policy, and [the public API](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir-option/compile.ts#L450-L458) may compile a distinct Linear program for a bridge. Record which path actually ran.

**Acceptance for an Acorn improvement.** [The speed guard](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/benchmarks/speed-guard/programs.mjs#L30-L52) feeds the parser its own source in ES2025 module mode. [The driver](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/tests/dogfood/acorn-prepared-options.mjs#L18-L23) checks the top-level type and end position and returns a body count. A positive count can coexist with a wrong subtree. Pair it with [the exact AST corpus](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/tests/dogfood/acorn-prepared-standalone-corpus.mjs#L405-L427), syntax-error comparisons and an untimed full-result oracle for the same input and build. A separate instrumented binary needs a documented relationship to the timed artifact.

Report compiler wall time and peak memory, uncompressed module and function-body bytes, instantiation, first parse, warmed full parse, allocated bytes per parse and retained bytes per live AST separately. Pin source, options, engine and artifact digests. Report paired medians and dispersion, with order alternation and clean processes. A smaller artifact with unchanged speed is an independent improvement. Static instruction counts and CPU sample shares are different observations. Neither justifies assigning milliseconds to a different build.

## Readability and ownership

I parsed selected large modules with the TypeScript compiler API, counting top-level import and function declarations and inclusive source lines from `getStart()` to `end`. These counts flag places where a small change can mix unrelated concerns.

| Module | Imports | Function declarations | Example of concentrated responsibility |
| --- | ---: | ---: | --- |
| [AST lowering](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir/from-ast.ts#L7892-L7930) | 219 | 381 | `lowerMethodCall` spans 740 lines, including private names, binding checks and early character-loop specialization. |
| [Historical code generation](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/codegen/index.ts#L5342-L5372) | 334 | 145 | `generateModule` spans 1,755 lines. |
| [Historical selector](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/legacy/ir-bridge/selection/select.ts#L11324-L11355) | 89 | 370 | `isPhase1Expr` spans 1,273 lines. |
| [Playground](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/website/playground/main.ts#L2253-L2278) | 21 | 140 | `t262Render` spans 591 lines in the same file as compilation and benchmarking. |

**First extraction.** Split one proven specialization out of `lowerMethodCall`, such as the character-loop read. Keep dispatch order visible in one place. A pure matcher returns evidence or declines before emitting instructions. Its lowerer takes that evidence and explicit storage, receiver and result requirements. Test a match, a near miss, shadowing and a side-effecting receiver. Require unchanged binary and source maps for a pure refactor, unchanged refusal identity, and before/after compiler timing for a hot path. Leave the frozen direct compiler intact.

**Second extraction.** Give the production Prepared entry a compiler-owned module with an explicit request and result type. Keep a compatibility re-export for harnesses and instrumentation. Today [the public compiler](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/src/ir-option/compile.ts#L8-L21) and [the benchmark bundler](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/benchmarks/speed-guard/run.mjs#L48-L60) both reach into `src/test262`. That makes test infrastructure look optional to someone packaging a compiler even though the path is required. Verify package, CLI, benchmark and harness bundles against the same source, including error locations and unsupported-code reports.

**Keep evidence durable.** Store new regression cases by observable contract near their shared fixture and link to issue history. The [edition ratchet](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/scripts/test262-edition-ratchet.ts#L10-L50) distinguishes per-test regressions, completed editions and missing inputs. [The pinned edition configuration](https://github.com/loopdive/js2/blob/69bdfd2016d41fcab90b4f64038c089b0de3fd45/scripts/test262-current-edition.json#L1-L7) names ES2015 as the inclusive queue bound. Preserve completed floors and compare individual verdicts across every affected edition. Report actual executed rows, skips and missing results. Neither a changed aggregate nor an IR flag establishes which program ran.

## Limits of this review

The local probes exercise source builds and selected small programs. They do not measure regression prevalence. I did not run full Vitest, Test262, Acorn, npm compatibility, the Rust toolchain, browser interaction, native GPU execution or a release. I did not audit vendored implementations, generated datasets, third-party actions, live runner settings or registry permissions. I examined the historical compiler, interpreter, regular expression engine, internationalization data, standalone host adapters and non-default toolchains in less depth than the Prepared path and bridge. The security recommendations concern defense in depth and operational verification.

The strongest immediate acceptance test is simple. A caller selecting one module must get the same behavior for every ordering of the same files, or a clear refusal before any executable is returned. Then preserve the distinctions the next stages depend on, down to a sign bit, a supplied argument and the presence of an array index.
