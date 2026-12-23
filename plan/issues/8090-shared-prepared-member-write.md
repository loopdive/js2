---
id: 8090
title: "Share constant-key writes across ordinary and callable receivers"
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
related: [7354, 7489, 8005, 8085]
assignee: "ttraenkler/codex"
---

## Problem

On 16 December 2026 at `f3f394865b604`, a constant-key assignment with a broad receiver type generated separate copies of OrdinarySet for objects and functions. Both routes use the same receiver, key and value. Strict failure diagnostics depend on the receiver kind. A closure lives under a different WasmGC root from an ordinary object. Checking only the latter and dropping both kinds from the fallback misroutes functions.

A standalone Prepared IR experiment reduced optimized Acorn Wasm from 2,930,227 to 2,909,300 bytes. It shortened the full warm parse in all 14 paired groups. The 79,562 dynamic Set calls still ran. The change reduces repeated type dispatch and duplicated code at each site.

## Implementation Plan

1. Specialize `constantWrite` in `src/ir/program/dynamic-member-access.ts` only with the native carrier test, a broad receiver set including objects, no proxy or unsupported kind, and a key other than `arguments`. Keep computed accesses and Reflect.set unchanged.
2. Test the already evaluated receiver for an ordinary carrier, then for a closure if needed. Share `putValue`, including typed-array conversion and sloppy failures. Use the first test to distinguish strict diagnostics only on rejection. Pass the remaining kinds to `memberAccess` after both possibilities have been ruled out. Never repeat an operand, conversion or setter.
3. In `tests/issue-8090-shared-prepared-member-write.test.ts`, compare observable results with native JS and count the live Set sites in an instrumented copy. Check ordinary and callable receivers, read-only properties, primitive rejection, a throwing setter, the function-specific arguments check, and conversion side effects for a Uint8Array and ordinary receivers.
4. Require the complete standalone Prepared path, exact ASTs, public API checks, token streams, mutation controls, JS-host binary identity and unchanged scoped test262 results. Measure full warm parsing against the same main, direct Wasm and native V8. Report compiler, optimizer, harness, cold parse and memory separately.

## Acorn measurement on 2026-12-16

The final implementation emitted exactly the experimental Acorn 8.16.0 binaries before and after O4. Raw SHA-256 was `57333c3065c6295487d6ff58b325bdd239af3b9208e1e05ae1f4b76378096f67`. O4 SHA-256 was `2ae87919c4783f0e13f35689be02a2a09379beed41ec5369068f3cf556b2db73`. Main O4 was `fe08f90f1e5c457b49793d36b00358227073db1ecf4959104db8d6e40440c19f`.

Acorn parsed its own unmodified ECMAScript 2025 module on Node 25.9.0 ARM64. Each of 14 new processes ran 20 warmups and 15 paired blocks with rotating order. The standalone WasmGC parser kept the AST inside the module and returned the body count of 422. Instruments were disabled during timing. All times are milliseconds. Compiler and O4 times are single builds. Binaryen omitted its unsupported flatten pass for standardized try_table. Direct Wasm was prebuilt. Native module load measures JS loading.

| Variant | Compiler | O4 | Harness | Read and hash | Module load | Init | Cold parse | Warm parse | Wasm bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 33,288 | 30,333 | 33.06 | 1.55 | 9.97 | 21.75 | 121.04 | 23.46 | 2,930,227 |
| Shared write | 32,609 | 30,401 | 32.24 | 1.54 | 9.95 | 21.74 | 116.06 | 22.06 | 2,909,300 |
| Historical direct | — | — | 33.57 | 1.58 | 7.42 | 24.77 | 265.63 | 71.70 | 2,925,509 |
| Native V8 | — | — | 34.07 | 0.39 | 2.32 | 0.06 | 17.59 | 4.02 | — |

The paired median change against the mean of two byte-identical copies of main was −6.33% across 14 groups, with a 95% bootstrap interval of −7.26% to −4.80%. Comparing the copies yielded +0.44% with an interval spanning zero. The new path reaches 0.182× V8 speed. Retained memory was unchanged at 6,283,931 bytes per AST. Allocations were 10,956,655 bytes per parse on main and 10,954,953 with sharing.

After O4, direct call sites to `js.object.set` fell from 1,623 to 951 and sites calling `__new_TypeError` fell from 8,806 to 7,929. Separate instrumented replays still counted 79,562 Set calls and 210,305 ordinary own-property searches per parse. The ARM64 body of Node shrank from 13,340 to 13,004 bytes. Native V8 used 912 bytes.

A separate combination with the seven-field layout from [PR 8178](https://github.com/loopdive/js2/pull/8178) took 22.12 ms and retained 5,788,723 bytes per AST. This issue changes only the write path.

Three warm replays per instrumented module agreed on all counters. In Wasm, `ref.test` executions fell from 15,843,942 to 14,627,489 and `ref.is_null` from 14,553,241 to 13,684,346. Conditional instructions (if, br_if, br_on_null and br_on_non_null) fell from 52,568,380 to 50,656,811. This includes 358,424 fewer in parseSubscript and 233,321 fewer in the main updateContext. The 5,352,129 conditional instructions in nextToken and the total 26,718,312 struct reads were unchanged. These are counts at the Wasm level. Native code generation may eliminate some instructions.

## Validation

The new test executes the unmodified module and a copy with counters. Six successful or attempted writes share one live Set instead of two disjoint sites with three visits each. It checks read-only diagnostics, single execution of setters, and conversion with both a returning and a throwing valueOf. The function-specific arguments check keeps its two paths.

The standalone Prepared corpus matched all 23 full ASTs and both public API controls with no imports or abort bodies before and after O4. The parser and tokenizer each matched 41,890 tokens including EOF and rejected four deliberately corrupted expectations per stream on both builds. All 49 mutation cases agreed with native V8. The 26 JS-host controls gave 15 byte-identical binaries and 11 identical compile refusals. All 320 selected standalone test262 verdicts, diagnostics and path checks matched main, including 102 passes, 42 failures and 176 compile errors. The sample does not cover full editions.

The eight scoped suites produced 43 passes and six failures. All six failed with identical names and diagnostics on unmodified main. One #7489 test expects rejection of a generator that the compiler now accepts. Four expect Boolean constructor flags where the shared contract now emits numeric constructor kinds. One abrupt-assignment test expects rejection of `missingLeft = 1`, which main accepts. The existing assertions are unchanged.
