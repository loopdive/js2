---
id: 8048
title: "Carry Boolean values across guarded Prepared method calls"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [8032, 8047]
assignee: "ttraenkler/codex"
---

# Carry Boolean values across guarded Prepared method calls

## Evidence

On 16 December 2026 at `8705b0ba374aa` the standalone Prepared compiler emitted a guarded method with 106,410 successful calls to eat during one unmodified Acorn 8.16.0 self-parse. Callers ultimately tested 82,523 results for truth. Another guarded call passed an omitted argument to next 31,327 times. The optimized Wasm still called the general truth conversion. In V8's ARM64 code for parseSubscript the inlined predicate sends 0 or 1 to the same continuation. Across four profiles of the complete IR parse, the truth helper accounted for 696 of 23,284 leaf samples. The direct cost is only one part of the gap.

## Implementation Plan

- Teach `guardSourceEntries` to use the registered native truth and interned Boolean box functions. Treat an unmodified formal used only by truth conversion as a bit when omitted or supplied by the registered box. Require proof for every normal return before exposing a bit to a caller. Keep the public closure signature and a single body.
- Emit private signatures at the guarded boundary. Keep receiver, environment, argument count and extras. Consume the actual callee and evaluated arguments once. On a tag miss, pass the original operands to the ordinary dispatcher and convert its return only for a truth consumer. An escaping result keeps its original value.
- Exercise hits, misses, aliasing, throwing getters, argument effects, mixed returns and control-flow exits. Compare complete raw and O4 ASTs, public API, token streams, scoped test262 across editions and JS-environment output. Check allocation, artifact size, native code and full warm time separately against main, its identical control, historical direct Wasm and native V8.


## Implementation and limits

The physical projection runs after invocation context lifting. It recognizes the registered native helpers by resolved identity, only with interned Boolean boxes. It rejects a parameter used as a value, assigned or aliased through a write. It rejects result specialization on a mixed return, fallthrough, a possible function-label exit or unsupported exception control flow. A tail transfer keeps the original signature to avoid adding a recursive adapter frame.

There is one body per selected method. The public entry translates the original closure ABI. Private wrappers choose their input and result independently at the actual call site. A final Boolean argument can cross as an i32 without reordering earlier arguments. On a tag miss the wrapper restores the original singleton, calls the ordinary dispatcher on the evaluated callee and operands, and runs the original truth conversion only when the caller required it.

Resolve all hits after discovering consumers. Otherwise an earlier escaping use may keep calling the public adapter. In the optimized module 41,554 truth consumers and 64,856 ordinary consumers reached the same private body of eat. The latter preserve the actual result. The guarded zero-argument call to next reached its private entry 31,327 times. Helpers and methods are selected without source names.

## Full parse on 16 December 2026

Acorn 8.16.0 parsed its own 230,975 bytes as an ECMAScript 2025 module on Node 25.9.0, ARM64. Each of 18 rotated groups ran both identical controls, the candidate, four experimental variants, the historical direct module and native JS. Each lane had 20 warmups and 15 measured blocks of two full parses. The table shows medians. Compiler and Binaryen times are individual observations under different machine loads. O4 omits the unsupported flatten pass with try_table. The direct artifact was reused. No profiler or counters ran in the timing processes.

| Build | Compiler s | O4 s | Harness ms | Read and hash ms | Load ms | Init ms | First ms | Warm ms | CPU ms | Wasm bytes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Base | 32.45 | 40.60 | 32.234 | 3.751 | 9.750 | 21.564 | 110.659 | 26.551 | 26.554 | 2,881,000 |
| Identical base | – | – | 32.222 | 1.514 | 9.747 | 21.487 | 108.440 | 26.446 | 26.456 | 2,881,000 |
| Results and omitted arguments | 35.92 | 30.21 | 32.536 | 5.686 | 9.776 | 21.569 | 111.450 | 26.248 | 26.238 | 2,883,303 |
| Private Boolean inputs and results | 48.01 | 39.81 | 32.294 | 5.758 | 9.759 | 21.396 | 111.841 | 26.114 | 26.111 | 2,883,630 |
| Historical direct | – | – | 32.307 | 7.207 | 7.227 | 23.747 | 273.007 | 71.098 | 70.880 | 2,925,509 |
| Native V8 | – | – | 32.073 | 1.721 | 2.244 | 0.058 | 16.876 | 3.968 | 3.965 | – |

The full warm parse took 26.114 ms against 26.551 and 26.446 ms for the identical controls, 71.098 ms for the historical direct Wasm path and 3.968 ms for native JS. The median paired time change was -1.17% with 14 wins in 18 groups. Throughput was 0.152× V8.

The paired measurement uses the mean of the two controls per block and the median change per group. The result is a small gain. The first-parse paired change was +0.25% with eight wins, so there is no evidence for a cold improvement. The O4 module grew by 2,630 bytes. Median allocations per parse were 10,951,824 bytes against 10,957,393 for the base. Retained bytes per AST were 6,283,927 against 6,283,928. These are separate heap measurements with two processes per build.

Counters on the exact O4 binaries recorded 773,552 to 623,236 general truth calls and 7,696,735 to 7,544,276 direct calls. Indirect calls stayed at 42,422. In the ARM64 TurboFan dumps the body of eat kept its 444 bytes with 37 static loads instead of 45. The private next body had 1,215 loads against 1,218 and measured 14,280 bytes against 14,292. These are individual bodies, excluding adapters and callees. Most of the work in next remains.

Base O4 SHA-256 `a487c6dfa3839e3c47d538f2e8c38b6f5bf00cba47f37577f382efcb6d16d543`. Candidate O4 SHA-256 `5973efcf4efb44dc2167757a490338f0b89f1f0ef1d8183d6e61c3a8a147fd7e`.

## Validation

- All 25 focused tests passed. Eleven fresh-realm scenarios compare with Node, including an alias that supplies extra arguments, the original receiver and strict Boolean identity. Separate Wasm counters witness input, omitted argument and result fast paths and dispatcher misses. Getter throws, reentry and callee replacement exercise evaluation order.
- Raw and O4 matched 23 ASTs, two public API cases and 41,890 tokens in each of the parser and tokenizer streams. Each stream rejected four deliberate corruptions. No imports and no aborted bodies. Extracting the wrapper planner reproduced the measured raw module byte for byte.
- The scoped cross-edition test262 comparison matched all 826 files on verdict, reachability, path verification and diagnostic. Both runners exited 1 with 545 passes (441 verified), 182 compile errors and 99 runtime failures. No verified binary length changed. These files check for collateral changes. The focused tests above exercise the transformation itself.
- JS-environment output matched on 15 binary hashes and 11 refusals. Type checking, formatting, inventory and both budgets passed. The repository's full architecture audit remains incomplete.
