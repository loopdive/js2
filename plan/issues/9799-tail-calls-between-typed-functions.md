---
id: 9799
title: "IR: a chain of strict tail calls has one frame again where the compiler proves a result"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: tail-call-optimization
es_edition: ES2015
goal: ir-full-coverage
related: [8731, 8456, 9065, 9173, 9045, 9582]
assignee: "ttraenkler/number-loops"
origin: "A test of 8456 that fails on main since PR 9356, reported by the thread that watches the merge queue."
---

# #9799 — a chain of strict tail calls has one frame again where the compiler proves a result

## Problem

§15.10: a call that strict code returns replaces the frame of its caller, so that a chain of any length runs. #8731 does
this for a call that is the last instruction before the `return`. "#8731 a chain of tail calls has one frame on both
backends" in `tests/issue-8456-linear-program-passes.test.ts` fails since `1d98f1a5964` (PR 9356) with "Maximum call
stack size exceeded":

```js
var even = function (n) { "use strict"; return n === 0 ? 2 : odd(n - 1, "extra"); };
var odd = function (n) { "use strict"; return n === 0 ? 3 : even(n - 1); };
```

#9173 proves that `even` gives a number, and gives it an f64 result. `odd` is called with an argument too many, through
the dispatcher, which gives a dynamic value. `even` has to unpack that number after the call, and `odd` has to pack the
one that `even` gives. Neither call is the last thing its caller does.

The same happens to function declarations with a proven result (#9065) that call a method, and to strings.

## Implementation Plan

| Change | Where |
| --- | --- |
| In a cycle of strict tail calls that the object flow sees, functions keep their proven results only where all of them have the same type | `src/ir/functions/tail-call-cycles.ts` (new), asked by `provenTypes` |
| Function literals that one call can reach lose the type of their result together | the same, and `withTailCalls` in `proven-types.ts` |
| A `return` in a `try` block, in front of a `finally` or in `for…of` is no tail call (§15.10.2). The source analysis took it for one, and only the pass behind it did not | `tailCallsOf` in `function-returns.ts` |

- Reused: `tailCallsOf`, the flow's answers to what a call runs and which code is strict, and `strongComponents`.
- Only cycles count. A function whose last call goes to one that never comes back to it keeps its typed result: it adds
  one frame, whatever the length of the chain.
- `classes/sealed-results.ts` has this rule for the members of sealed classes. It works on the calls that a sealed class
  knows and on their storage, not on proven types, so the two share `tailCallsOf` and nothing else.

### Acceptance criteria

- The test of 8456 passes, and so do chains through a function and a method, a parameter, and strings.
- A cycle of functions that all give numbers keeps its f64 results.
- Programs without such a cycle keep their bytes.
- Code quality: the rule stands in one module, and no graph search is written a second time.

## Result

- The test of 8456 passes. `tests/issue-9799-tail-call-cycles.test.ts` has five chains of 100,000 calls on both backends,
  four of which overflow on main (the fifth did in the review, with more rounds, and has them now), and three programs
  whose results keep their f64. Each of the two rules that keep it, when taken out, makes one of these fail.
- The 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes as on main `1b66e9925`.
- 8456, 8731, 9045, 9065, 9091, 9173, 9302 and 9582: 419 tests pass, 22 fail, and the same 22 fail on main.
- What a real cycle costs: `f` below is a proven number, and only every thousandth call goes through the method. It now
  gives dynamic values and takes 56 ms instead of 26 on linear memory, 68 instead of 26 on WasmGC (Node 25.9, median of
  9). §15.10 leaves no choice there.

  ```js
  const o = { slow(n) { return f(n - 1); } };
  function f(n) { if (n === 0) return 0.5; if (n % 1000 === 0) return o.slow(n); return f(n - 1) + 0.5; }
  ```

## Review

A fresh reader found the bug and its variants repaired, and nothing that compiles on main refused or wrong. Repaired
since: calls in a `try` block took the f64 away and made a program four times slower (now the same bytes and time as
main), scripts with an `export` were taken for strict code, the search for cycles was written by hand, and one test of
the kept types tested something else.

## Not done

A chain still overflows, as on main, where the function calls only itself but another arm of the same expression gives a
dynamic value: `return n === 0 ? box.v : even(n - 1)`. The arms are joined as a dynamic value, which is unpacked behind
the call. Written with `if (n === 0) return box.v;` it runs. The arms of a returned expression would have to be converted
each on its own.
