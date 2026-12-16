---
id: 7964
title: "Give lexical for-in declarations an iteration binding in Prepared standalone"
status: done
created: 2026-12-12
updated: 2026-12-12
completed: 2026-12-12
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
goal: ir-full-coverage
related: [7354, 7363, 7377]
sprint: current
---

# Lexical declarations in Prepared for-in loops

A lexical loop declaration shadows its outer binding while evaluating the receiver. The head binding is uninitialized during that evaluation. Each live key then initializes a new binding for the body. The previous compiler treated declarations in these heads as requests for existing function or script variables. Twelve Annex B originals reached that refusal when combined with the lexical eval work.

## Implementation

- Route plain `let` and `const` identifiers through the existing dynamic enumerator. Initialize the binding after the live-key check so deletion during enumeration can skip a later key.
- Represent an immutable key as an SSA value. A mutable binding written only within its iteration uses a slot. A binding captured by a nested function uses a fresh cell per iteration so closures from that iteration share its writes.
- Emit the realm's ReferenceError when evaluating the receiver must first read the head. Refuse other head-dependent receivers, including closures which could retain the uninitialized environment, and direct eval in the loop. The existing immutable-write check continues to refuse assignment to a const binding.
- Exercise the original corpus across editions, Node agreement with inverted-result controls, and JS-environment output. Check the original eval cases again with the separate lexical eval change applied.

## Verification

On December 12, 2026, the source and harness search identified 75 of 53,589 Test262 originals with a plain lexical for-in declaration, including recognized literal dynamic code. All 75 ran with forced applicable strict reruns on Node 25.9.0. On public main `f8e5a032d9d8`, 15 passed. With the new bindings, 37 passed. Nine compilation refusals and thirteen runtime failures became passes. This adds 16 original files in the official ES5 edition and six in later coverage. All 15 previous passes, 36 unchanged compilation errors and two unchanged runtime failures retained their verdicts. All 22 new passes carry a standalone WasmGC execution receipt matching the assembled test source, including six strict reruns.

Separately, with the lexical eval change `b9e4614cf87a`, the affected 56-file ES5 eval cohort rose from 36 to 48 passes. Twelve additional files reached and executed their original assertions; eight still had a compilation refusal. These twelve eval cases are distinct from the 22 gains above.

Focused Node controls verify per-iteration mutable cells, shared reads and writes after escape, by-value capture for const keys, outer scope restoration, deletion of a pending key, accessor suppression, and the TDZ's genuine ReferenceError. A direct assignment to a const key and a write through an escaped closure both throw TypeError in Node. Prepared refuses the direct write at the immutable binding check and the escaping write at mutable capture planning. The complex receiver controls preserve refusal when skipping an earlier effect or a retained head binding could change behavior.

On public main `ef9de5248493`, the same 75-file pair again produced 15 and 37 passes. The first candidate invocation had four compile timeouts during host contention. A separate rerun at the unchanged budget produced three of the 22 gains and restored the existing runtime failure on `staging/sm/Array/sort_proxy.js`. All 72 emitted JS-environment binaries across 104 primary/strict harness sources were byte-identical and the 32 refusal diagnostics matched.

The union of the two manifests contains 119 distinct originals. Applying the production eval change from `b9e4614cf87a` to `ef9de5248493` yielded 51 passes. Adding lexical for-in yielded 85. The 34 gains comprised 28 official ES5 files and six others. Twenty-one moved from compile error to pass and thirteen from runtime failure to pass. All 51 previous passes, 32 compilation errors and two runtime failures remained in the same categories. All 34 new passes carried matching WasmGC execution receipts. The combined experiment used the normal budgets without a retry of the cohort.
