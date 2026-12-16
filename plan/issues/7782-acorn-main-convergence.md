---
id: 7782
title: "Bring the verified standalone Acorn compiler onto main"
status: done
created: 2026-12-04
updated: 2026-12-08
completed: 2026-12-08
priority: high
feasibility: hard
reasoning_effort: high
horizon: m
sprint: current
task_type: implementation
area: compiler, ir, dogfood
goal: ir-full-coverage
related: [7684, 7685, 7774]
---

# Compile and measure the pinned Acorn module from main

At upstream commit `53b8df2169fa` on 2026-12-04, required Prepared Standalone
WasmGC compilation of Acorn 8.16.0 stops at the module binding `TokenType`.
An experimental source build parses all 23 inputs with exact AST agreement,
zero imports and zero abort bodies. Its optimized module is 5,659,625 bytes.
Neither its corpus result nor its warm parse time is an upstream measurement.

## Implementation Plan

- Integrate the reviewed module storage, function value, iterator and
  exception changes. Preserve declaration identity and storage across files.
- Exercise the parser, including named captures, Unicode properties and
  BigInt literals, against the pinned JavaScript source with the same options.
- Validate the compiler through its public required Prepared entry point.
  Keep exact field, array, BigInt and RegExp comparisons for all 23 inputs.
- Integrate reviewed WasmGC optimizations after their correctness checks.
  Compare the warm self-parse with the old direct compiler and native V8.
  Report source compilation, module compilation, initialization, harness
  overhead and cold parse separately. Record bytes and the measured revision.

## Acceptance

The compiler checked out from upstream main builds unmodified Acorn through
the standalone IR path and passes the corpus. Record the upstream revision,
artifact digest and paired warm timings. Existing edition and JS-environment
checks must pass on the combined changes.

## Integration measurements

On 2026-12-04 a three-way composition against the reviewed module, iterator and
ReferenceError changes reproduced the 21/23 baseline byte for byte
(SHA-256 `afdfa2271e209d172350df5d28830d7e6bb65d7ef93038928a2670cfabf56f77`).
The remaining failing inputs were `corpus/escapes-unicode.js` and `corpus/regex.js`.

After adding RegExp capture names, Unicode categories, and String matching, the
same pinned driver produced 23/23 exact ASTs. With the private GC carrier and
invocation changes plus the ordinary-storage, flat-string and key-comparison
changes, the raw module measured 7,083,777 bytes. Its SHA-256 was
`4979b68b1b2b9699f79b28ba4b7255531c631a13719f677d3727d7be3229b08e`.
It had zero imports and zero abort bodies. Source compilation took 627.5 s
during concurrent validation. These are local integration results from the
composed source, pending reproduction on the merged upstream revision.

The optimized 23/23 candidate measured 6,536,141 bytes (SHA-256
`0fe2e2eaec3e52e7bd4b7626ff890339ed540b17846c399188c3a58d21781d48`).
On Node 25.9.0, forward/reverse warm self-parse medians were 395.01/376.10 ms,
versus 701.01/677.82 ms before the combined physical and lookup changes. The
paired improvement was 43.33% (95% interval 41.60–45.00%). In that same run
the historical source build took 116.72/107.74 ms, direct Wasm 79.66/74.81 ms,
and native V8 5.27/4.39 ms. All times in this comparison exclude startup and
compilation. The release target still requires porting more of the fast path.

For the optimized composed candidate the Wasm optimization took 185.3 s.
Node compiled its Wasm module in 15.03/14.41 ms, initialization took
31.89/32.61 ms, and the residual process/harness overhead was 29.28/35.38 ms.
The first cold parse took 1081.63/1200.07 ms. These timings use forward/reverse
process orders and the same artifact as the warm comparison.

On the same 23-case composition, an isolated comparison of PR #7788 changed
one of 1,081 raw function bodies. The O4 control reproduced the preceding
6,536,141-byte artifact exactly. The candidate grew by 138 bytes. Both passed
all 23 AST comparisons. Forward/reverse warm medians fell from 353.91/386.54
to 279.40/307.00 ms. It won 34 of 36 paired blocks, with a median reduction of
21.11% (block-bootstrap 95% interval 20.18–21.75%). Separate instrumentation
counted 10,973,552 hash calls per self-parse before and 519,799 after.

## Verification from the combined Git source

On 2026-12-04 the public compiler API on source tree
`8dc7237df2328ff7d5139e39c87edfcd0466ba3a` compiled the pinned Acorn and
driver in 562.99 s under concurrent validation. It emitted zero imports and
zero abort bodies. The 7,081,662-byte raw module passed all 23 AST comparisons
(SHA-256 `58733ca034e5596456b8604d2ec20ddb4c70518bb1643b3e672f3b48beaf5e8d`).
Binaryen O4 took a separate 158.25 s with the standard try_table-compatible
pass list. The 6,533,665-byte optimized module passed the same 23 comparisons
(SHA-256 `00615290c8fbfc726ca26888e372b9e495da0f4e10b5abba61e7a249c7e157f2`).
Self-parse matched 32,487 AST nodes and 169,803 fields in both builds.

Upstream main `c5d74455c55a`, including PR #7814, stopped before emission on
the same input and driver. Its first diagnostic was `module binding TokenType
has no exact typed storage: not-direct`. The Acorn input SHA-256 was
`efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`;
the generated driver SHA-256 was
`2d627d62409ca2a8d5dd6ea3d10b4826c42503e601870458d0ac4a5bf86d0d11`.

## Release review and repaired build

An ordinary object can inherit `RegExp.prototype[Symbol.match]` and provide an
own `exec`. The first combined build converted such an object to a string and
returned a different match than Node. The repaired build authenticates the
inherited matcher before conversion and preserves the receiver of the custom
`exec`. Its constructor also recognizes the unsupported RegExp-copy case before
attempting conversion. Regression tests cover the inherited protocol, an
ordinary string key, a builtin fallback on an unbranded receiver, and explicit
refusal for unsupported symbol/constructor handling.

The repaired raw module is 7,082,600 bytes with no imports or abort bodies
(SHA-256 `3ea6d3574c01c9db1e6f470e65e9859794e372ea46a58f589ad94b9200140cb1`).
Binaryen O4 produced 6,535,120 bytes in 254.9 s during concurrent validation
(SHA-256 `a4800209e4eaa9ee17b0f53774dcdb18edf02651d4146e9d7812ec80f30143ba`).
Each artifact passed all 23 AST comparisons. The earlier uncorrected Git source
also matched upstream in 42/42 raw binary comparisons over default JS-host,
forced-direct JS-host, and forced-direct standalone.

## Source integration on December 4

The input, driver, ES2025 module options, native Acorn reference and direct
Wasm reference are the same in these comparisons. Each candidate raw and O4
module passes all 23 AST comparisons and has zero imports. The raw compiler
reports zero abort bodies. Timed runs use uninstrumented O4 modules and Node
25.9.0. Each order uses 16 warmups followed by 18 rotating blocks with two
parses per lane per block.

| Comparison, warm self-parse | Control, ms | Candidate, ms | Direct Wasm, ms | Native V8, ms |
| --- | ---: | ---: | ---: | ---: |
| Guarded ASCII scanners vs. `8efbae7f` | 277.85 / 274.03 | 242.30 / 240.20 | 70.41 / 71.59 | 4.02 / 4.01 |
| Scanners and object access vs. `8efbae7f` | 275.01 / 275.25 | 210.01 / 205.02 | 71.96 / 70.99 | 3.99 / 4.39 |

Times are forward / reverse order. For the scanner source at `e3e1fd65`,
paired wall time fell 12.88% and 11.88%. For the combined source at
`f39f5374` it fell 23.59% (95% block-bootstrap interval 22.99–24.79%) and
25.73% (25.22–25.97%). This second comparison includes #7787, #7790, #7822,
#7824 and #7825. It is a measurement of their combination.

The combined raw and O4 artifacts are 7,086,598 and 6,538,511 bytes. Their
respective SHA-256 digests are
`2c30e71e07190a28a3d87ac1e4c149ad39a2579dc4c89f80969aa98f0fa41a8c`
and `678cc70e23569bbdfa2a12a1c8440d66acd0b9ca10e1e1f500671a05ee6967d7`.
Source compilation took 710.42 s and Binaryen optimization took 152.32 s
during concurrent validation. V8 Wasm compilation took 15.11/13.62 ms,
initialization 27.69/25.94 ms, process/harness startup 25.75/25.36 ms, and
the first parse 789.01/777.98 ms.

In separate instrumented raw modules, all three warm parses gave the same
counts. Relative to `8efbae7f`, the combined build cut source property reads
from 6,632,181 to 5,413,503, general builtin lookups from 6,865,149 to
1,047,152, and calls to the realm initializer from 9,876,629 to 201,313.

### Receiver-kind narrowing

The source at `d893128abacc` also includes the proven conversion receiver
kinds from #7784. A normal BigInt method call excludes null and undefined
after successfully reading the method. Detached calls retain the complete
receiver set. The combined BigInt and conversion suites pass all 17 tests.
Against public main `d81d0afa`, all 42 binary pairs agree across default
JS-host, direct JS-host and direct standalone, including full Acorn. All 84
binaries validate.

| Wasm artifact | Size, bytes | SHA-256 |
| --- | ---: | --- |
| Raw | 5,398,031 | `b7a15449d1b564d5fc622c0846d33218d0996caf4e10691eaeee019404b0b9f4` |
| O4 | 5,293,445 | `fa2b9e2cd98a3353379d182a761f560230cedc4f9c65458fc5fa0b8e8fcc48da` |

Versus `f39f5374`, O4 saves 1,245,066 bytes (19.04%). For every one of
the 1,081 named raw Wasm functions, the measured number of entries per
self-parse was identical across both builds in three repetitions. The warm
medians for control and candidate were 207.40 and 208.91 ms forward, then
205.45 and 204.46 ms reverse. The forward paired wall-time change was
+1.39% (95% interval +0.83% to +3.11%). The reverse change was −0.63%
(−1.74% to +0.44%). The demonstrated benefit here is size. Direct Wasm
took 72.90/72.71 ms and native V8 took 4.02/4.49 ms.

Source compilation took 281.06 s and Binaryen took 92.36 s. These builds
ran under different concurrent workloads. Wasm compilation took 11.91/12.78 ms,
initialization 23.95/27.10 ms, process/harness startup 26.24/25.68 ms,
and cold first parse 619.71/681.96 ms. On the narrowed module raw and O4
again matched all 23 ASTs, including 32,487 nodes and 169,803 fields for self.

### RegExp review fixes on the integration branch

Source commit `b17bfef6bc1d` corrects the zero BigInt case in RegExp flags
and property descriptors by sharing the realm's ToBoolean helper. Unsupported
own-name queries on partially modelled prototypes now identify the prototype
at the refusal site. RegExp flag parsing uses the shared flag table. All 392
focused tests in six suites passed. Against main `d81d0afa`, all 42 binary
pairs matched byte for byte and all 84 modules validated.

The required standalone compiler produced the 5,397,787-byte raw module
in 330.85 s (SHA-256 `74fad4bb99f767e566b0befa3a82fe7860f19b5aac22b427425389ac58a87c30`). Offline Binaryen O4 took 116.73 s
and produced 5,293,206 bytes (SHA-256 `ae79c91e7c5ae7ce0fc24f48db28b83361d3017f9de1b732c0a43c8c07d13392`). Raw and O4 matched
all 23 ASTs, including Acorn's own source. Both have zero imports, and the
compiler reported zero abort bodies.

## Landing on main (2026-12-08)

The integration stack (#7821 and its chain #7840 → #7877, tip `16bc3b123`)
was merged with upstream main `439496ce4` and then `e9c0e083e` on branch
`claude/acorn-stack-on-main`, and lands as one PR. It covers the child issues
#7772, #7788, #7791, #7793, #7794, #7796, #7797, #7799, #7800, #7801, #7802,
#7805, #7811 and #7818, each set to `done` here.

Conflict resolutions that change behaviour:

- The ASCII prefix scanner keeps the stack's combined exit bitmap
  (`js.object.advance-ascii-prefix`: 7 externref + 8 i32).
- The internal GC carrier projection stays in the clean backend layer
  (`src/backend/wasmgc/program/internal-gc-carriers.ts`).
- Fresh-record initial writes are lowered run by run, so own-data groups
  (#7794) take the runs between record initializers (#7837).
- Main's fixed `%RegExp.prototype%` (#7826) wins: a write of its `exec`
  aborts at the write instead of reaching the stack's live-exec check.
- Main's global var eval (#7965) joins the stack's caller eval kinds. A
  qualifying global eval site now also stops the caller-eval candidates, as a
  lexical block eval already did.
- `mayIntroduceGlobal` (#7372) uses the stack's predicate: function-local
  declarations no longer count as global declarations.

Tests that main already failed in files the stack changes were updated to
main's behaviour: `new.target` lowers, so the #7354 F0 rows refuse at a
`debugger` statement; a sloppy callee's receiver is the global object (#7737);
an undeclared global write is read back (#7919).

The stack's dead-binding elision keeps every Script var once the global object
may be observed. Main's undeclared-global writes (#7919) turn off when the
Script spells `eval`, and the kept `$262` shim spells it, so 7 ES5 files
regressed in the queue (11.13.1-4-1, directive-prologue `*-accsr-*-runtime`).
Two uses no longer pin the Script vars: `Object.getOwnPropertyDescriptor(this,
"k")` / `Object.hasOwn(this, "k")` (reads one named key, the mention scan
records it), and `Object.defineProperty(o, …)` where `o` is only ever an object
literal (the accessor cannot reach the global object's chain unless the file
spells `__proto__` or `setPrototypeOf`).

### Measurement

Same 4-core cloud box, `acorn-ir-bench2` (compileMulti of acorn.mjs plus a
`parseSelf` driver, `__module_init`, then 20 warm calls), saved binaries
replayed alternately three times each:

| Build | Bytes (raw) | Fastest warm parse | Median |
| --- | --- | --- | --- |
| main `439496ce4` | 4,378,171 | 276–304 ms | 322–386 ms |
| this branch | 4,320,345 | 136–143 ms | 162–170 ms |

Native V8 took 8–11 ms on the same runs. SHA-256 of the branch module:
`df0e97f1815436652eb70176139497d934346f849d943e19194fc64296102121`.
The pinned corpus (`tests/dogfood/acorn-prepared-standalone-corpus.mjs`)
matched 23/23 ASTs on the merged tree.
