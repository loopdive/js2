---
id: 8731
title: "Proper tail calls in strict code on the Prepared path"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [602, 822, 839, 1972, 2554, 8642]
assignee: "ttraenkler/prepared-tail-calls"
loc-budget-allow:
  # 2026-12-23 (#8731): the rule that a function reads its frame at entry (+32 lines) stands at the four methods that
  # emit such a read or a direct call, which only the builder sees. The other three files get the mark: +3, +2 and +1.
  - src/ir/builder.ts
  - src/ir/core/nodes.ts
  - src/ir/from-ast.ts
  - src/ir/lower-generic.ts
func-budget-allow:
  # 2026-12-23 (#8731): one line each, the mark set and the mark read.
  - src/ir/from-ast.ts::lowerFunctionAstToIr
  - src/ir/lower-generic.ts::lowerIrFunctionBody
---

# Proper tail calls in strict code

§15.10: in strict code, a call in tail position replaces its caller's frame. The Prepared path emits `call` and
`return`, so 100000 calls in a chain overflow the stack.

## Implementation Plan

### Measurement

Standalone, `TEST262_COMPILER_PATH=ir`, real harness, main `39e4cc268c`, 2026-12-23. 33 files are named `tco-*`; none
passes. The trials are throwaway code, kept out of the branch.

| Trial | Pass of 33 |
| --- | --- |
| `call` before `return` becomes `return_call`, in source functions only | 0 |
| the same in every function, and the dispatcher without its save and restore | 23 |

- In the first trial the source frames are gone and the stack is full of `__call_fn_method_1`: the dispatcher saves
  `this`, the argument count and the extra arguments, calls inside a `try_table`, and restores them.
- 4 files (2 of `??`, 2 of `?:`) keep their call, because the lowering stores the arm's result in a local first:
  `call; local.set t` in the arm, `local.get t; return` behind it.
- 6 files need other work: direct `eval` (3), tagged templates in a closure (2), `$262.createRealm` (1).
- So the target is 27 of 33.
- Control with the second trial: 100 files that passed on main (`this`, `arguments`, `new.target`, `call`, `apply`,
  `bind`, `try`, classes, others): 96 pass, 4 skipped, none lost.

Time of four small loops, three runs each on a loaded machine, so only the direction counts: the second trial was
faster in all 12 pairs (a call through the dispatcher 217 to 505 ms against 566 to 841 ms, the others 7 to 42 %).
It drops the save and restore of every call, more than the plan does. Size: equal, or 137 to 138 bytes less.

### Which calls

§15.10.2: a call whose result strict code returns as it is. `return f()`, the last operand of `,`, `&&`, `||` and
`??`, both arms of `?:`, an arrow's expression body; through a direct call or through the dispatcher.

Not converted:

- a call in a `try` block, or in a `catch` with a `finally`: the pass does not enter a `try_table`;
- generators, async functions and constructors: they are never marked;
- a call with work behind it: an iterator close, a boxed or converted result, a constructor's check of its result. The
  call is then not the last instruction before the `return`;
- a callee whose Wasm result type differs from the caller's, or is `externref`.

### Target structure

1. `hasTailCall` (`src/ir/functions/function-returns.ts`) decides from the source whether a function has such a call. The
   builder marks its IR function (`properTail`), and its `return` instructions carry the mark into Wasm.
2. `src/wasm/model/tail-calls.ts` (new) holds the one rule for "in tail position", taken out of
   `src/codegen/ir-tail-call.ts`. Both pipelines use it. Which call may convert stays each pass's decision.
3. `src/backend/wasmgc/program/tail-frames.ts` (new) runs last in `finalizeInternalGcProgram`, because earlier passes
   decline a body with a `return_call`. It converts the marked functions. A dispatcher reached this way gets a tail
   form, which is its own body without the save, the `try_table` and the restore. `invocationExpression` already
   recognises that boundary, so no second dispatcher is built.
4. Who restores: where an ordinary dispatcher call began the chain, that call, on return and on a throw. Where a direct
   call began it, nobody: the changed globals stay, for the caller and for whatever the host calls next.
5. Who could see them. In the program, a dispatcher sets its callee's state, and a direct call of a function that reads
   `this` is refused. The caller itself: `IrFunctionBuilder` refuses a read of `this`, the argument count, the extra
   arguments or `new.target` after the first direct call, and in any nested body (a loop could run it again). Every
   producer already read them at entry. The host's next call: `src/backend/wasmgc/program/clean-entries.ts` (new) gives
   each export an entry that first sets the state the module starts with. The review found this one: an exported
   function saw the last callee's `this`. The entry resets at its start, because a throw skips its end, and it stands
   beside the function, because a call from the program keeps its state. The host starts nothing else: Wasm's start
   runs once, before any export, and a deferred start is an export. Promise jobs run in the drain that ends the start,
   each through a dispatcher.
6. The switch: `finalizeInternalGcProgram` runs for the standalone target only.

### Acceptance criteria

- 27 of the 33 files pass and no control file loses its pass.
- Programs without a strict tail call keep their bytes (805 programs of `scripts/prepared-byte-identity.mts`).
- A test against node for each reader of the frame, and one that fails when a function reads its frame late.
- Quality: one rule for tail position, no second dispatcher builder, no list of function names.

## Result

Base main `83115f319d`, 2026-12-23, standalone, real harness.

| Set | Before | After |
| --- | --- | --- |
| 33 `tco-*` files | 0 | 27 |
| 100 control files | 96 pass, 4 skipped | 96 pass, 4 skipped |

- Bytes: 802 of 805 programs equal. The other 3 are module code, so strict, with `return f(…)`. The ordinary pipeline,
  against main `36388b7e14`: 14 of 14 programs equal (13 playground examples, one with tail calls).
- Four loops of 5 million calls, this branch against main `36388b7e14`, five runs each on a loaded machine (load 57 to 80), so only the
  direction counts: faster in 17 of 20 pairs.

| Loop | Bytes before | after | Median ms before | after |
| --- | --- | --- | --- | --- |
| direct call | 23350 | 23349 | 586 | 287 |
| call through the dispatcher | 56523 | 56682 | 648 | 479 |
| recursion | 23392 | 23391 | 682 | 480 |
| method | 49182 | 49328 | 780 | 527 |

A program whose tail calls go through the dispatcher grows by one tail form per arity it uses. Where a module keeps
some of the state in globals, each of its exports also gets an entry of a few instructions.

## Limits

- A dispatcher that `invocationExpression` does not recognise keeps its frame.
- WASI keeps ordinary calls until someone has tested Wasmtime. The switch is `finalizeInternalGcProgram`.
- A standalone module that keeps the `externref` carrier (its exports take or return JS values) converts only calls
  with other results: Wasmtime 47 lost an `externref` across `return_call`.
- `f.apply(…)` and a bound function's call in tail position keep a frame for the built-in: 100000 of them overflow.
  `f.call(…)`, `Reflect.apply(…)` and `f(...list)` do not.
- Six files need other work: direct `eval` (3), tagged templates in a closure (2), `$262.createRealm` (1).
- Class fields and async function declarations that return a call are refused on this path today, so they have no test.
  A field initializer has no `return` and is never marked.
- Issue #8642 (`using`, open) must put the disposal behind the returned value, as an iterator's close is.
