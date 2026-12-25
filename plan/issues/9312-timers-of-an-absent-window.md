---
id: 9312
title: "Prepared path: window.setTimeout in a program without a window links the whole timer library"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [8917, 8373]
related: [8917, 8373, 8045]
---

# #9312: timers of a `window` that does not exist

## Problem

Since #8917 a program that names `setTimeout` gets the timer library, also where it names it only as in

```js
if (typeof window != "undefined" && window.setTimeout) window.setTimeout(step, 25);
```

A standalone program has no `window`, so this code never runs. Octane's harness has these lines, and with the library, its
promises and its typed arrays every property access of the program becomes a more general one: richards took 2.51 ms per run
instead of 1.28.

## Implementation Plan

- `src/ir/realm-library/absent-globals.ts`, new: which of `STANDALONE_ABSENT_GLOBAL_NAMES` the sources of a program read a member of
  and never make. A name counts as made where it is spelled in any other way than `window.k` and `typeof window`: as a
  variable, a parameter, a property, a string. None is absent where the code holds the global object as a value
  (`globalThis[k]`, `f(globalThis)`): it may make a global of any name. The `this` of a sloppy function does not count as
  the global object here, since every constructor and method would (`list.push(this)`).
- `namesLibrary` (`realm-library/demand.ts`) takes these names: a property of such an object is no key of a library.
- `demandedLibraries` asks once for all sources and dynamic-code texts, since another module may make the object.

Acceptance: the program above gets no library, a program that makes a `window` does, also by a computed name. Quality: one question
in one module, no second list of host names.

## Result

2026-12-25, Node 22, main `214fdac77a`, two runs at once, least time per run, Prepared path:

| Octane | Before | After |
| --- | ---: | ---: |
| richards | 2.51 ms, 572 kB, compiled in 10.4 s | 1.28 ms, 363 kB, 5.4 s |

A review with fresh context found that the first version lost the timers of a program that computes the name
(`for (const k of "window self".split(" ")) globalThis[k] = globalThis`). Such a program keeps the library now.
Left out: a computed name written through a sloppy function's `this` (`(function () { this["win" + "dow"] = this; })()`).
