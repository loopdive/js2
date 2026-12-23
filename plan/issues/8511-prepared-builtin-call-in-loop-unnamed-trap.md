---
id: 8511
title: "Prepared IR path: a Math call beside a read with an unknown key traps without a name"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
language_feature: built-in-functions
goal: ir-full-coverage
sprint: current
related: [7354, 7564, 7566, 8482, 8501, 8543]
---

# #8511 — a Math call beside a read with an unknown key traps without a name

## Problem (measured)

```js
var g = function (v) { return v; };
g(1);
var a = ["p", "q"], o = { p: 1, q: 2 };
for (var i = 0; i < 2; i++) { Math.floor(i); o[a[i]]; }
```

The program ended in a bare `unreachable` in `__call_fn_method_1`. Node runs it. Seen on main b8631823f1, 1fa8225669 and
280badb5e3, 2026-12-22, standalone, `prepared-program-required`.

## Cause

The loop is not needed; one read with a key the compiler does not know is enough: `o[k()]; Math.floor(1.5);`.

- Such a read may name a key writer (`Object["define" + p]`), so `foldsBuiltinMember` answers that `Math.floor` may have
  been replaced. That is right: a getter can replace it (a test does).
- The call is then a Get on the realm's `Math` and a call of what it finds. `heldBuiltinRungs` gives such a call the
  built-ins it may meet, but only `pow`, `log`, `atan2`, `min` and `max` of Math had an algorithm there.
- Every other method went to the dispatcher (`js.closure.call:N`), which runs source functions only. Its arm for a
  built-in was a bare `unreachable`. #8501 found the same arm from RegExp and Array methods.

## Implementation Plan

**Where.** Both parts extend what exists; no new mechanism.

1. *The call works.* `mathFixed` (`src/ir/program/builtin-method-algorithms.ts`) already is one parameterised algorithm
   for `pow`, `log` and `atan2`. It takes every numeric method with fixed parameters. `REALM_OBJECT_ALGORITHMS`
   (`dynamic-prototype-methods.ts`) lists those this path can write (`WRITTEN_FIXED_MATH_METHODS`, `src/shared/contracts/math-methods.ts`): the ones the
   backend writes in place and the ones marked `library: "exact"`. A test holds the mark equal to `EXACT_MATH_LIBRARY`,
   which the legalization may not import. Porting `sin` (#7896) means one mark. The realm catalog reads the same list.
   A rung for any other method would refuse a program that only holds it as a value, and such programs compile today.
2. *The abort has a name.* The dispatcher's arm calls `__call_of_a_builtin_this_program_cannot_call_through_a_value`, an empty
   function that traps, as the realm's typed arrays and unmodelled rows do. The trap's innermost frame then says what is
   missing. The invocation owner reserves it where a dispatcher can meet a built-in. For that the fact "the realm holds
   built-ins" moves from the fill to the reservation, and `ClosureInvocationFailure` holds the closure root and the
   abort as one field.

**Acceptance.** The program above and its variants give Node's answer, also where a getter replaces `Math.floor` in the
loop. No bare `unreachable` remains in the dispatcher. No program that compiled is refused. Quality: no second list of
Math methods, no new branch in the dispatcher.

## Limits

- `asinh`, `acosh`, `atanh`, `cbrt`, `sin`, `cos`, `tan`, `sinh`, `cosh`, `tanh`, `expm1`, `log10`, `log1p` and `log2`
  have no exact library body yet (#7566). A direct call is refused by name (a few constant inputs are folded); a call through the realm is the named abort.
  `hypot`, `f16round` and `random` have no numeric intrinsic: likewise, refused by name or the named abort. A test pins
  the list of all 17. (`sumPrecise` was the 18th until #8359 gave it an algorithm on main.)
- A method whose name the source does not spell is not callable through a value, though this path can write it:
  `Math["flo" + "or"](1.5)` and `[1.5].map(Math["ce" + "il"])` are the named abort. With `var h = Math.floor;` anywhere
  in the program the first one runs. That was so before; #8543 is the plan to lift it. Two rows pin it.
- The Array methods without an algorithm now abort by name; they still do not run. (`JSON.stringify` was among them until
  #8363 gave it an algorithm on main; its test row is an agreement check since the merge of 2026-12-22.)

## Results (2026-12-22, standalone, `prepared-program-required`)

Main e5731fa4c2 against this change (the source of 8723612340):

| Run | Main | This change |
| --- | --- | --- |
| `built-ins/Math`, 327 files | 306 pass | 306 pass, none lost or gained |
| Guard, 554 files (194 skipped) | 360 pass | 360 pass, none lost |
| `scripts/prepared-byte-identity.mts`, 805 rows | | 803 identical |

The two changed rows hold a built-in as a value beside a dispatcher: `var g = Math.max;` 33,780 to 33,841 bytes (+61) and
a program of conversions 58,775 to 58,837 (+62). That is the abort's function with its name.

The rows understate the effect on ordinary programs. The review compiled 39 programs with a `print` prelude: all grew,
most by 60 to 80 bytes. A program with `typeof` of a held `Math.floor` grew by 2,261 (32,550 to 34,811) and one that
calls 14 held methods in a loop by 4,097, because each held method now has its code there.

Speed, from the same review: a call of a held `Math.max` in a program that holds 14 other Math methods went from 65.7 to
82.7 ms for 1,000,000 calls, because the callee is compared with one method after the other and `min` and `max` come
late. That order is the catalog's, which `Object.getOwnPropertyNames(Math)` shows, so it stays. Calls of user functions
through a value cost the same (270 and 264 ms).

The fix gains no test262 file in these lists. Its use is ordinary code: any program with one read by an unknown key
could not call `Math.floor`.
