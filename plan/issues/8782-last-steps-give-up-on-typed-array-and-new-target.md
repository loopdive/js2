---
id: 8782
title: "One TypedArray or new.target in a program switches off steps for fast property reads and calls"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
sprint: current
priority: medium
horizon: m
feasibility: medium
task_type: performance
area: codegen
goal: performance
related: [8626, 8759]
---

# #8782: one TypedArray or `new.target` switches off optimizations of the whole program

The compiler's last step (`finalizeInternalGcProgram`) recognizes runtime functions by their instructions. Two of them have another
form as soon as a program uses a certain feature anywhere. Then a part of the step gives up for the **whole program**.

| A program that uses | Function not recognized | What gives up |
|---|---|---|
| a TypedArray | `js.object.get`: it begins with a TypedArray check, and `fusePropertyReads` expects its `block` first | 8 steps for property reads, from `fusePropertyReads` to `passReceiverArguments` |
| `new.target` | `__call_fn_method_0`: its exit after an exception also clears `__construct_target` and `__construct_callee`, and `invocationExpression` allows only the three call globals there | `liftInvocationContext`: the call context as parameters instead of globals |

A program on a precompiled library (#8759) always has both, because the library holds the whole runtime.

## Measured

2026-12-23, PR 8664 at 2d520a55bf (main 917c2d0945), without `exceptionKindExport`. A loop of property reads, 2 million rounds:

| Program | Functions changed by `liftInvocationContext` | by the property steps |
|---|---|---|
| the loop, from source | 8 | 7 |
| with `var bytes = new Uint8Array(2)` in front | 8 | **0** |
| with a function that reads `new.target` in front | **0** | 7 |
| the loop on the library | **0** | **0** |

Speed, median of 9: on the library 209 ms, from source 191 ms (load 5, second of two rounds, the first was too noisy). With the TypedArray 202 against
183 ms in one round (load 3), the other round was too noisy. For `new.target` no difference can be shown with this loop: it makes no calls.

## Implementation Plan

The runtime states what the steps need, or builds the function so that they need no statement.

**TypedArray.** `js.object.get` begins with the fast reads of ordinary objects and has the TypedArray's arm behind them:

- `buildBuiltinFunctionGet` answers `ordinaryHits`, the number of its leading instructions that return only what is right
  for a TypedArray too. `withTypedArrayAccess` puts the arm behind them instead of in front. `fusePropertyReads` then
  finds the `block` it expects and needs no change and no mark.
- That is right for a hit in the object's own storage, because an element key is never in a TypedArray's storage. It is
  wrong for the step to the parent: `ta["5"]` past the end is `undefined`, also where a prototype has a property `"5"`.
  So before that step the fast read asks `js.object.typed-array-key` and stops at an element key (`elementKey` in
  `buildHintedDataGet`). Every other name goes on to the parent there, also on an `ArrayBuffer` or `DataView`, which
  share the carrier. The first version stopped at the carrier instead; the review measured that this made inherited
  names slower, and every method call such as `ta.set` reads one.

**`new.target`.** `InvocationContextSlots.constructRecord` names the two globals that a call helper clears when its call
throws. `invocationExpression` accepts an exit that restores the three call globals and then clears exactly these. Such a
helper keeps its exception handler after the lift, because the clearing must still happen.

A step that gives up stays quiet for a user. The tests look at the steps' results, so they fail.

Acceptance

- A program with a TypedArray, with `new.target` and with both has the steps, and a test pins that.
- A program with neither is byte-identical. The others behave as in Node.
- No program loses a step, by a count over Test262 files before and after.
- Quality: no new comparison of instructions in the property step, and no copy of the string wrapper's rule.

## Results

2026-12-23, main 62145ad1.

**Which step gives up, and why.** 300 Test262 files, compiled without `exceptionKindExport`; 153 compile, 147 are refused
before and after:

| Step | Gives up because | before | after |
| --- | --- | --- | --- |
| property steps | `js.object.get` does not begin with a `block` | 10, all with TypedArrays | 0 |
| property steps | the program has no read with a hinted base: only the direct steps run, as intended | 24 | 24 |
| `liftInvocationContext` | a call helper's exit clears the construct record | 14 | 0 |

None of the 14 has `new.target` in its text. The realm adds the record on its own, for example for classes, so the second
cause concerns more programs than the title says. No other function was found that a step fails to recognize.

The 805 programs of `tests/fixtures/prepared-proving-programs.json` say little here: 721 never reach the property steps.
They are byte-identical before and after.

**Speed: no gain shown.** Six loops of 1.5 million rounds, 15 runs each, alternating, on a machine where two byte-identical
modules differ by up to 20 %. Fastest run, before and after:

| Loop | with | ms |
| --- | --- | --- |
| property reads | neither (identical modules) | 697, 571 |
| property reads | a TypedArray | 647, 636 |
| property reads | both | 676, 587 |
| method calls | neither (identical modules) | 287, 277 |
| method calls | `new.target` | 318, 280 |
| method calls | both | 432, 399 |

The calls point the right way, but the difference is inside the noise.

**Reads on a TypedArray or buffer**, 1 million rounds, fastest of 9, two rounds each, V8 of Node 25:

| Read through one function | before | first version | now |
| --- | --- | --- | --- |
| inherited name, `Uint8Array` | 508, 483 | 535, 515 | 515, 484 |
| inherited name, `ArrayBuffer` | 463, 453 | 504, 488 | 468, 459 |
| own name, `Uint8Array` | 230, 221 | 210, 212 | 216, 211 |
| element, key `"0"` or `"1"` | 1811, 1788 | 1803, 1804 | 1812, 1822 |

**The kept handler** for `new.target` is pinned only by the hand-built module in `tests/prepared-invocation-context.test.ts`.
Neither the author nor the reviewer (44 checks) found a program in which the record survives without it.

**Not measured:** a program on the precompiled library (#8759), whose code is not on main.
