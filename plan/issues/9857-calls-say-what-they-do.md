---
id: 9857
title: "Calls say what they do: the effects of each function reach its callers"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: l
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9051, 9052, 9188, 9566]
loc-budget-allow:
  # 2026-12-26: +3, one optional field of the call instruction and its import; the type is in call-effects.ts.
  - src/ir/core/nodes.ts
---

# #9857 — Calls say what they do

## Problem

`effects.ts` tells every pass what an instruction reads, writes, creates and throws. For a call of a function of the
program it says "anything", and for most operations of the runtime too. So a value read before a call is read again after
it, a call whose result nobody needs stays, and no pass can move anything across a call.

Measured on main `611d14cef` (2026-12-26), after the versions for guessed parameters are made: about 10 % of all
instructions count as "anything". In a count over 16 small programs the most frequent ones are calls of functions (927),
`js.object.get` (574), `js.object.intrinsic` (407) and the number formatter (197). In Acorn 19,974 calls do.

## Implementation Plan

1. `src/ir/core/call-effects.ts`: `IrCallEffects`, plain data that a call instruction carries (`effects`). A field and no
   side table, because a stored function stage (#9188) is asked by the content of the function: what a callee does is then
   part of the question. Sums are shared objects.
2. `src/ir/analysis/program-effects.ts` sums up each function over the strong components of the call graph, callees
   first. A call that names no function, and a getter or setter where the program has one, does what any function that is a
   value does. What suspends, or has no description, counts as anything.
3. `src/ir/passes/describe-calls.ts` writes the answers on the calls, once, behind the last pass that gives calls other
   targets. The passes behind it only make functions do less, so an answer stays true.
4. `runtime-operations.ts`: a row may write, and may say that it runs functions of the program. About 45 rows more.
5. `gvn-core.ts` reuses the answer of what may throw: the first one has run, so the second would not throw. It goes at
   once, because dead-code elimination would keep it.

**Reused:** `strongComponents`, `indexCallUnits`, `ownEffectsOf`, the kinds of memory. **Shared:** whether the program has
accessors that run in it is one function now (`program-accessors.ts`), for the invocation plan and for this analysis.

**Correctness:** a summary may be too large, never too small. Programs that change state behind getters, setters,
callbacks, `valueOf`, `arguments` and calls three deep run against JavaScript on both backends.
**Quality:** one table for runtime operations, one place that sums up, no pass with its own list of harmless calls.

## Not in this issue

- Which object a place belongs to: `a.x` and `b.x` are still one place.
- Moving calls out of loops needs to know whether a call can trap; the sum does not say so yet.
- The remaining runtime operations (iterators, regular expressions, JSON, `delete`).
- `class.new` and `closure.call` themselves still count as anything for the passes.

## Results (2026-12-26, against main `611d14cef`, four-core cloud VM)

- **Known calls.** In Acorn the passes now know what 15,449 of 26,150 calls do; 14,094 of them write nothing. Summing up takes
  45 ms of the build. In twelve small programs between half and all of the calls are known.
- **Speed: no measurable change.** Acorn parsing its own source: best run 19.3 ms before and 19.4 ms after. Compile time:
  55.5 s and 55.9 s with both builds at once.
- **Size** after `wasm-opt`: Acorn with its source 1,975,626 to 1,972,822 bytes; 16 small programs between -0.6 % and
  +0.2 %.
- **What blocks Acorn:** none of its 4,696 property reads goes away. It defines a few getters, so every read may run one,
  and a getter counts as any function that is a value. The next step is which properties can have a getter at all.

## Checks

- A review with fresh context ran about 75 programs. It found one wrong program (a value used after the repeated call that
  made it was removed, in an arm or a loop condition) and five smaller points; all are fixed, with tests.
- The 76 test files of #7354 against main: one difference, a function that js2 replaces by an abort counted as harmless, so
  an unused call of it was dropped. A body that ends the program now keeps its calls.
