---
id: 8013
title: "Reuse guarded invocation for constructors reached through source bindings"
status: done
completed: 2026-12-15
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7791, 7988, 8002, 8012]
assignee: "ttraenkler/codex"
---

# Reuse guarded invocation for constructors reached through source bindings

## Evidence

On 15 December 2026 the required standalone Acorn 8.16.0 build at [the allocation-origin change](https://github.com/loopdive/js2/pull/8094) (`80b7f6a88f62`) had 71 `dyn.construct` sites before dynamic legalization. Of these, 61 read ten distinct source globals. Each has a projected source closure stored into that same binding. Seven other sites construct realm intrinsics and three take the current receiver. The instrumented build reproduced the control SHA-256 `3619b1f203dc610235f7770e4bf1759af2f57fc96d0a6aa951b63683bd55cfd6`, 23 exact ASTs and both API cases.

An earlier [experiment](https://github.com/loopdive/js2/pull/7526#issuecomment-7751708962) reached 41,131 of 41,132 dynamic construction calls by selecting a candidate by spelling. Rebinding and shadowing make spelling a poor selection mechanism. Using the compiler's existing binding identity also avoids a new syntax analysis and changes to method owner selection.

## Implementation Plan

1. In `src/ir/program/function-value-projection.ts` connect a projected closure's direct store to its source global and a construction's evaluated callee to the corresponding direct load. Use the same canonical binding key regardless of unit order. A candidate is a prediction. Only the identity test on the evaluated closure can authorize the fast call.
2. Collect associations on the existing use-count walk in `src/ir/program/dynamic-value-legalization.ts`. Preserve method hints. In `src/ir/program/dynamic-function-operations.ts` pass the candidate only to ordinary invocation, leaving construction checks, bound calls, prototype lookup, receiver, argument effects and return replacement in place. Keep construction generic when the program observes `new.target`. Use the existing dispatcher and guarded invocation ABI. In `src/backend/wasmgc/program/invocation-context-plan.ts` require an actual candidate call before running the allocation scan. [Session C owns independently proved targets](https://github.com/loopdive/js2/pull/7526#issuecomment-7752035958).
3. In `tests/issue-8013-prepared-construct-bindings.test.ts` check activation, mutation and miss behavior on compiled standalone code. Compare the parent and candidate on unchanged Acorn, using raw and O4 AST and public API receipts, token and mutation comparisons, direct-call counters, compact storage, allocated and retained heap, and a paired full warm parse with a duplicate control, historical direct Wasm and native V8. In `tests/issue-8012-prepared-closure-origin.test.ts` isolate the untagged control and exercise method and constructor candidates separately. Check host bytes, affected test262 verdicts and refusal behavior separately.

## Result on 15 December 2026

The compiler, tests and scripts of the control at `6887262eef1a` match [main at 5cb8f4fcf700](https://github.com/loopdive/js2/commit/5cb8f4fcf7005fb354bd6fec74a860a1faef3102). The implementation in `aa6f68b34fab` reuses the existing definition and use walks. A single projected closure store and the source binding of the evaluated callee nominate a target. A pre-existing method hint wins. Ambiguous targets and incompatible arguments stay dynamic. The backend checks the private tag on the actual closure and uses its environment and the actual argument count. A miss goes through the original dispatcher with the evaluated arguments. The allocation, prototype read and constructor return handling are unchanged. The invocation planner skips the extra backend walk unless it has both an allocation and a candidate call.

For the full Acorn parse, the new O4 binary is byte-identical to the earlier preserved-origin experiment. The control is also byte-identical to its counter control. Separate instrumented copies returned 422 statements and identical counters in three parses each. The 41,132 generic constructor calls become 41,131 direct target calls and one generic call. Both builds perform 41,095 compact creations. The [origin change](https://github.com/loopdive/js2/pull/8094) makes that combination possible. Direct Wasm calls do not imply machine-code inlining.

### Paired full parse

Unchanged Acorn 8.16.0 parsing its own ES2025 module on ARM64, Node 25.9.0, V8 14.1.146.11-node.25. Required Prepared standalone WasmGC, zero imports. Six fresh process groups per variant with rotating order, 20 warm-ups, 15 blocks of two full parses per child. Times are medians of process medians. Source compilation and Binaryen O4 are single builds, in seconds. Binaryen omitted its incompatible flatten pass for try_table. Harness startup, module compilation or JS import, initialization, first parse, warm parse and warm thread CPU are in ms. The historical direct artifact was reused.

| Variant | Source s | O4 s | Harness | Module | Init | First | Warm | CPU | V8 speed | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Before integer consumers | 35.131 | 32.703 | 31.298 | 9.752 | 21.164 | 123.323 | 32.254 | 32.264 | 0.122× | 2,974,719 |
| Before integer consumers with guarded constructors | 31.882 | 32.113 | 32.285 | 9.671 | 21.050 | 123.243 | 32.131 | 32.140 | 0.122× | 2,975,797 |
| Main | 34.974 | 32.224 | 31.585 | 9.722 | 21.284 | 123.689 | 32.053 | 32.057 | 0.122× | 2,973,628 |
| Identical control | — | — | 32.414 | 9.626 | 21.020 | 124.692 | 32.047 | 32.043 | 0.122× | 2,973,628 |
| Main with guarded constructors | 30.536 | 31.545 | 31.571 | 9.639 | 21.111 | 125.548 | 31.985 | 31.979 | 0.123× | 2,974,706 |
| Historical direct Wasm | — | — | 31.804 | 6.951 | 23.481 | 258.213 | 70.033 | 69.804 | 0.056× | 2,925,509 |
| V8 JavaScript | — | — | 31.677 | 2.229 | 0.053 | 16.665 | 3.920 | 3.906 | 1.000× | — |

The median paired wall change against the mean of the controls was −0.51% (−1.53% to +1.35%). Identical controls varied from −1.42% to +1.21%. The interaction with integer consumers also changes sign. No reliable independent speedup or extra joint speedup. O4 grows by 1,078 bytes. Separate heap runs gave 11,418,604 versus 11,419,266 bytes allocated per parse and 6,745,855 retained bytes per AST for both. Historical direct Wasm allocated 23,661,374 bytes per parse, V8 allocated 6,003,829 and retained 3,726,313 per AST. The direct driver lacks an AST retention export.

The control O4 SHA-256 is `4b783994eb5a398972da8e8587843c7f9906ee02ac1fb6d0dc41ca6b028635cc`. Candidate raw and O4 are `1b5566d20f08d537e4e33e3bcceafdb89f4a6d0002190d42d3d51430afe37358` and `2864673829af5070ad74ded3f040ba69b6e62cb69eb038d39bb4242c47993b78`. Acorn input SHA-256 is `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`.

### Remaining cost and validation

On the same ARM64 runtime, the last observed TurboFan instruction sections for startNode and startNodeAt shrink from 4,192 and 5,016 to 3,164 and 4,000 bytes. Together they contain 8 indirect call sites (blr), down from 20. The Node body itself grows from 12,608 to 12,660 bytes. Native V8 uses 864 and 884 bytes for the two callers including the inlined Node. These are static code sizes including cold paths. They exclude out-of-line helpers and do not predict elapsed time.

The ARM64 TurboFan output of native JavaScript inlines Node in startNode and startNodeAt. After checking the callee and receiver, the fast path reserves 64 bytes and stores fields directly. The Wasm sites still check constructability, read the live prototype and allocate a record before the guarded call. All 32,468 Node three-field initializations succeeded, yet they performed 292,212 prototype table probes. Six option reads per node add another 194,808 reads. These counts establish work remaining, without assigning time shares. Any reusable absence proof must cover both prototype objects and invalidate on mutation, including deletion followed by insertion with unchanged property count.

- Raw and O4 each matched 23 full ASTs and both public API cases, with zero imports and no raw abort bodies. The separate token driver checked 41,890 entries each through tokenizer and parser in both modes, rejecting four deliberate corruptions per stream. An additional constructor driver matched 22 native observations in each mode including capture, argument effects, rebinding, prototype replacement and new.target.
- 29 focused tests passed including the untagged, method-tagged and constructor-tagged compact allocation controls. The new tests also cover shadowing, same-arity target replacement, primitive and object returns, and multiple origins.
- The standalone IR comparison registered 761 paths on each side. All 755 official verdicts agreed, with 520 passes (484 verified IR executions and 36 without verified IR execution), 148 failures and 87 compilation errors. All twelve changed binary lengths in that group passed. Six excluded staging files were run separately with proposals included. Both sides had four failures and two compilation errors. Status, path verification, reached-test flag and error text matched on every row. The comparison covers this targeted manifest only.
- JS-host comparison matched the lengths and SHA-256 of thirteen ordinary and two admitted Prepared builds. Eleven Prepared refusals were identical. Type checking, dialect, size, function, coercion and oracle gates passed. The dead-export check passed in preservation mode. Existing nonliteral imports in src/optimize.ts and src/runtime/platform-capability-adapter.ts keep strict closure unverified.
