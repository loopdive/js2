---
id: 7754
title: "Fuse a checked ASCII prefix in Prepared standalone tokenizer loops"
status: done
completed: 2026-12-25
created: 2026-12-03
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [3673, 7724]
sprint: current
loc-budget-allow:
  - src/ir/from-ast.ts
---

# Fuse a checked ASCII prefix in Prepared standalone tokenizer loops

A tokenizer loop can spend most of its time recovering an integer position and
string from an object, selecting two methods, calling a small character
predicate, and writing the advanced position. When those effects can be
proved absent for an ASCII run, the compiler can scan code units and publish
the final position once.

## Implementation Plan

Recognize the model before Prepared Standalone while lowering. Enumerate the
128 possible ASCII values through the restricted lexical predicate and prove
a one-code-unit advancement for every admitted value. Limit the plan to private
loop state that can be reconstructed after a prefix.

Store compiler-private source identities only in closures that supply an
admitted method. The native helper checks live data descriptors, the two
selected method identities, the writable integer position, the string and
the real current String prototype method. It advances the maximal admitted
ASCII prefix. Getter calls, property changes, a failed proof and everything
after the prefix are handled by the original loop. No parser-library names
participate in recognition. Existing direct and JS-host binaries should remain
byte-identical for the focused fixture.

Keep the AST-to-IR lowerer limited to wiring the checked call and optional
local flag. Put the proof and Wasm body in separate leaves. Reuse the
existing source-function initializer, realm lookup, native string view and
property-entry layout. The LOC allowance covers the call site in the already
large AST-to-IR lowerer.

## Evidence

On upstream `31c2f92e5ec7` the Required Prepared source fixture agreed with
V8 in eleven cases, including lookup and String overrides, getters,
non-writable position, and handoff at an escape or non-ASCII input. A
separately instrumented Wasm artifact consumed 3, 2, 2 and 4 code units on
the four positive rows and consumed none on the seven fallback rows. The
older declaration-as-value limitation on this upstream commit means the
fixture initializes its constructor with a function expression.

The old direct Standalone, JS-host and an unrelated Required Prepared compile
were byte-identical across matched current-upstream compiler bundles. The
root regression test covers runtime effects and source-proof refusals.


The complete Acorn measurement comes from the independently integrated
Acorn compiler. Its source-authentication provider uses source text already
held in that experimental compiler. The upstream implementation authenticates
only the eligible source sites without depending on experimental reflection
or property-storage changes. In two quiet opposite-order runs on Apple M4
and Node 25.9.0, Acorn 8.16.0 parsed its own 230,975-byte ES2025 module.
The guarded implementation won all 62 matched pairs and used 10.40% less
time. Warm medians were 191.796 and 191.202 ms, with 213.991 and 214.479 ms
for the integrated control. Old direct Wasm recorded 72.498 and 70.732 ms.
Native V8 recorded 3.993 and 4.035 ms. The raw and O4 experimental artifacts
both passed 23/23 exact AST comparisons. The runtime produced 16,191 positive
prefix calls and bypassed 87,546 published position updates per self-parse.
These measurements establish the end-to-end benefit of the approach in the
integrated compiler. The new upstream source identity implementation has
focused execution evidence.

Both the upstream control and this branch refuse the full pinned Acorn module
at the same existing Prepared boundary. `TokenType` has no exact typed
module storage (`not-direct` at line 2). The root regression test remains
independent of that unfinished module admission.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7787 (`ce1be7022e`, 2026-12-07).
