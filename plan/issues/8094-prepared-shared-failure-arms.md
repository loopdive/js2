---
id: 8094
title: "Share repeated failure arms in standalone Prepared code"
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
related: [8013, 8047, 8090, 8092]
assignee: "ttraenkler/codex"
---

## Problem

The ordinary object path is small. A strict write also carries a large fallback for primitive receivers with prototype queries, site-specific unsupported-operation diagnostics and TypeErrors. Repeating this tree in a hot method inflates both the module and the code a later inliner sees.

On 16 December 2026 the full standalone Prepared IR build with [PR 8187](https://github.com/loopdive/js2/pull/8187) had the same compiler sources as main `71e60f94aa63e`. Its O4 module was 2,909,737 bytes. TurboFan emitted 43,492 bytes of ARM64 instructions for parseSubscript and 8,620 for finishToken. The corresponding JavaScript entries in V8 occupied 7,704 and 1,016 bytes.

## Implementation Plan

1. Extract repeated, closed, throw-heavy arms in `src/backend/wasmgc/program/cold-branches.ts` at the standalone WasmGC projection in `internal-gc-carriers.ts`, after live field selection and before number specialization. Reuse the instruction DAG traversal and physical type index. Keep this single pass independent of source names and of JavaScript operation selection.
2. Keep the condition, success arm, evaluated inputs and caller's handlers. Preserve operand order, mutable loads, calls, exceptions, error messages and site numbers on the selected arm. Require private immediate spills and reject escaping writes, unknown control flow and unsupported representations before rewriting. Share a helper only with structurally identical arms after parameter substitution.
3. Prove activation and test both decisions with real compiled fixtures including strict and sloppy writes, prototype inspection, exceptions and diagnostics. Check structural refusal controls. Compare raw and O4 ASTs, tokens, API, mutation cases, affected test262 verdicts and byte-identical JS outputs.
4. Measure complete warm parses alongside duplicate, direct and V8 controls. Report compiler, optimizer, harness, module, initialization, cold and warm times separately. Accept a substantial independently measured reduction of generated code with no established warm slowdown. Do not infer a runtime improvement from size.

## Result

The backend now turns 886 repeated fallback sites into calls to three private functions (876, 3 and 7 sites). It leaves the original conditional and hot arm in each caller. Only constants, immutable message references and local reads may move into the argument list. Calls, mutable globals and thrown tags retain their original order. Source-marked instructions, control transfers, escaping locals and singleton groups stay in place. The traversal counts surviving sites after an outer arm hides its children and follows shared buffers from other parents.

### Complete Acorn parse

On 16 December 2026, Acorn 8.16.0 parsed its own unmodified module as ECMAScript 2025 on ARM64, Node 25.9.0. The comparison uses the compiler sources of main `22c24b258608`. Ten groups rotate and reverse the lane order, with 20 warm-ups per lane and 15 interleaved blocks of two full parses per lane. Each row gives the median of group medians in milliseconds. Compiler and Binaryen columns are single build observations in seconds. Both builds omit Binaryen's unsupported flatten pass for standardized try_table. The direct artifact was built previously. The final compiler after review reproduced the benchmark's raw and optimized binaries byte for byte. Its build timings are shown below.

| Lane | Compiler s | O4 s | Process and harness ms | Read and hash ms | Load or compile ms | Init ms | First parse ms | Warm ms | Wasm bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 31.59 | 30.37 | 32.06 | 1.55 | 9.69 | 21.01 | 115.27 | 21.30 | 2,909,737 |
| Same main module again | — | — | 31.86 | 1.48 | 9.64 | 21.11 | 110.15 | 21.33 | 2,909,737 |
| Shared arms | 31.13 | 25.27 | 32.46 | 1.43 | 9.50 | 17.19 | 96.59 | 21.19 | 2,720,296 |
| Direct Wasm | — | — | 31.57 | 1.50 | 6.99 | 23.45 | 255.36 | 70.84 | 2,925,509 |
| Native V8 | — | — | 31.83 | 0.37 | 2.22 | 0.05 | 16.68 | 3.94 | — |

The O4 module saves 189,441 bytes (6.51%). Raw Wasm fell from 3,031,117 to 2,865,300 bytes. The paired warm change against the two main controls is −0.008% with a 95% group bootstrap interval of −1.29% to +1.44% and five favorable groups out of ten. The candidate reaches 0.186× native V8. Allocation was 10.316 MB per parse on both builds, with 5.789 MB retained per AST. Native V8 used 6.061 and 3.739 MB respectively. Direct Wasm allocated 23.658 MB per parse. Its retained size was unavailable.

| ARM64 function | Main bytes | Shared bytes | V8 JS bytes |
| --- | ---: | ---: | ---: |
| parseSubscript | 43,492 | 19,908 | 7,704 |
| finishToken | 8,620 | 6,556 | 1,016 |
| nextToken | 14,856 | 12,456 | 3,912 or 4,056 |

Static direct call sites in the O4 module fell from 41,415 to 30,071. Instrumented copies still executed exactly 6,930,835 direct calls, 50,242,243 conditional operations and 26,677,920 struct reads per full parse. The size win comes from removing repeated code on exits the benchmark does not take. The next runtime target is forwarding a known stored value into a guarded method continuation, invalidating it on observable lookups and intervening effects.

Input SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`. Main O4 `8f149ccc0771a0c4066193fee0ccdcb92a08755f1739bf0516f4ea65eff93a3c`. Shared O4 `4da7eecf09d1e97e6ad7d25e1d91e20d796535b9d663ae485f197dd9cdb1a0e8`.

### Verification

- Raw and O4 standalone Prepared builds had zero imports, no fallback bodies, 23/23 exact ASTs and 2/2 API cases each. Both modes matched 41,890 entries in each of the parser and tokenizer streams and rejected all four deliberate corruptions per stream.
- Eleven new tests plus the adjacent read and write regressions passed. The integration test traps a shared helper in a copy to prove execution. The structural tests include distinct thrown site IDs, mutable globals, escaping spills, nested candidates and deep blocks.
- An independent fixture checked 24 checkpoints with and without instrumentation. An inherited setter on Number.prototype still triggers the existing unsupported-operation diagnostic at the original beta write on both builds. Native JS executes the setter. This case is still unsupported.
- The 18 mutation checks and 49 object controls passed. All 320 selected cross-edition test262 outcomes and diagnostics matched the baseline, including 102 passes, 42 failures and 176 compile errors. All 26 JS-host artifacts matched byte for byte. The sample covers a subset of the full suite.
- A fresh review identified the need to test differing integer site IDs and decouple outlining from successful read fusion. The new throw test and the common projection callback address both. The reviewer rechecked the fixes.
