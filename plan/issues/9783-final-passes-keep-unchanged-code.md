---
id: 9783
title: "Final passes keep the code they do not change"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
goal: performance
parent: 9375
related: [9375, 9188, 8538]
assignee: "ttraenkler/claude-incremental-rebuild"
---

# #9783 — Final passes keep the code they do not change

A child of [9375](9375-rebuild-only-what-changed.md).

## Problem

A pass over the neutral Wasm code copies every instruction with nested code, and every function, even where it changes
nothing. So no later step can see that a function is the one it saw before, and each answer about it is worked out
again.

Measured 2026-12-26 on main `0233303a0`, Acorn in one file, final passes: 859,896 instructions with nested code go
through `rewriteChildren`. In 632,413 of them (74 %) nothing changes, and they were copied all the same.

## Implementation Plan

- `src/wasm/model/instruction-walk.ts` holds the rule, once: `keptList` (a list), `withBody` (a
  function) and `rewriteChildren` (an instruction) give back what they were given when the contents stay.
- `replaceChildren` is the old behaviour under its own name. One pass needs it: `realm-state.ts` gives a shared buffer
  one version for each way into it.
- The passes that wrote `{ ...fn, body: rewrite(fn.body) }` say `withBody(fn, rewrite(fn.body))`.
- `projectionRewriter`, the shared rewriter of buffers in a DAG, keeps buffers. `scope-scan-guards.ts` had its own
  version of it and now uses that one.
- `forwardAsciiWordProofs` changed a nested buffer in place. That is not allowed once a buffer can be shared with the
  input, so it builds a new one.
- `cold-branches.ts`, `receiver-writes.ts` and `profiled-field-order.ts` drop their own versions of the rule.
- `inlineGuardedMethods` no longer writes into a nested buffer either.
- `retypeCode` keeps blocks, locals and functions whose types stay.

### Acceptance

- The 805 programs of `scripts/prepared-byte-identity.mts` and Acorn have the same bytes as before.
- The final passes are not slower.
- Code quality: the rule exists once; the passes touched here have no copy of it.

## Result

2026-12-26, against main `f4a1cc3f1`:

- 805 of 805 programs give the same output, and the code of Acorn behind the final passes is the same.
- The final passes alone, on the captured neutral code of Acorn, three runs each: 6.5, 6.6 and 6.4 s before, 5.5, 6.3
  and 5.5 s after.

This is the ground for the next step of 9375: an answer about a function can be kept beside the function itself.

### Not covered

- `rewriteReceiverBody` and `predicate-flow.ts` fill a list after its parent refers to it, so there is nothing to compare
  yet, and they still copy. Comparing there would split a shared buffer in two; a test holds that.
- `realm-state.ts` still copies, see above.
- `receiver-layout-bodies.ts` and `receiver-field-storage.ts` have their own walk like `projectionRewriter`. They already
  keep what does not change; they move to the shared one with their reuse step.
