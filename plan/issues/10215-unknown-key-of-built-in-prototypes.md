---
id: 10215
title: "The analysis of Lodash finishes again: an unknown key does not walk through all built-in prototypes"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9943, 10163]
---

# #10215 — An unknown key on the prototypes of the language

## Problem

Since #9943 a file with the text `"__proto__"` counts every key that it does not spell as a possible `__proto__`.
Lodash has the text in `hasOwnProperty.call(object, '__proto__')`. Each `object[key]` then also gave the prototype,
which for an array or a function is an object of the language. Another unknown key on that gives anything, the next
prototype and one of its methods, so every value of the file met every other. The analysis reached its limit of
2,000,000 calls after 20 to 34 s and gave up, and with it all that is built on it.

## Implementation Plan

- `ProgramFlow.#aboveUnspelled` (`src/ir/analysis/object-flow/program-flow.ts`): for a key that only may be
  `__proto__`, a prototype of the language counts as "anything". Prototypes that the file creates are followed as
  before.
- `ProgramFlow.keptIn`: what arrives in a built-in object then may run anywhere, since such a read no longer finds it.
  There are three ways in, and each asks it: a store (`#put`), the elements that an array method puts there (`insert`)
  and `setPrototypeOf`. An accessor on a built-in object was handed out already.
- An audit (#9067) asks which built-in objects a file reaches and keeps the old way.
- Code quality: one new method beside `#above`, and one place for the rule about built-in objects.

Tried and dropped: not counting a text that is only asked for (`hasOwnProperty.call(x, "__proto__")`). The function
that gets the text is often not known (Lodash takes it from an object that may be the global one), and a `Proxy` passes
it on, so functions that run would have been left out.

## Result (2026-12-27, main b11c823de5, Node 25, one machine)

| Lodash 4.18.1 | Before | After |
| --- | --- | --- |
| Analysis finishes | no | yes |
| Values met as callee | over 3,000,000 at the limit | 264,960 |
| Time | 20 to 34 s | 4.9 s |

semver, marked, minimatch and js-yaml take exactly the same steps as before, Acorn 0.2 % fewer.

`tests/issue-10215-unknown-key-of-built-in.test.ts` compares 103 small programs with Node: functions and values stored in
built-in objects and reached with unknown keys, and ways on which the text becomes a key. It also bounds the calls for
Lodash. A review with fresh context generated 2,300 more programs (11 built-in objects, 25 ways to store, 14 values, 11
ways to reach them) and found that `insert` and `setPrototypeOf` went past the first version of the second step. With
`keptIn` none of them is wrong.

Not repaired, older than this: `new Proxy({}, { get(t, k) { t[k] = …; } })["__proto__"]`, where a spelled `__proto__`
reaches the trap as a key without counting as one.
