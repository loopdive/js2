---
id: 8782
title: "One TypedArray or new.target in a program switches off steps for fast property reads and calls"
status: backlog
created: 2026-12-23
updated: 2026-12-23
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

To be written by the one who takes it. Two directions:

- The runtime states what the step needs (where the ordinary path of `js.object.get` begins, which globals a call helper restores),
  and the step stops comparing instructions.
- The step accepts the two forms above. That is smaller, and the next form breaks it again.

Acceptance

- All four programs above have the steps, and a test pins that by counting the changed functions.
- The first program is byte-identical. The others behave as in Node.
- No other program loses a step. That needs a count of the programs in `tests/` that leave the step early today, before and after.
