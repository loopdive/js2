---
id: 9121
title: "IR: a function that returns an element makes its typed array a general object"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8968, 8993, 9049, 9107]
assignee: "ttraenkler/claude-glorp"
origin: "Project lead, 2026-12-24: find out why js2 is slow on the programs of github.com/wasm-fyi/glorp, and improve it"
---

# #9121 — A function that answers an element

## Problem

An element that may be missing is read as the number NaN where its user cannot tell the two apart (#8993). A `return`
counted as a user that can, so the array stayed a general object (2026-12-24, three of the 198 glorp programs):

```js
function litVal(lit) { const a = assign[lit > 0 ? lit : -lit]; return lit > 0 ? a : -a; }      litVal(l0) < 0
function lookupIp(ip) { let best = nextHop[0]; … return best; }                               hash ^ lookupIp(ip)
```

## Implementation Plan

| Step | Where |
|---|---|
| A `return` cannot tell if no call can, for a function whose every call is in sight | `isConsumedAsNumber` in `src/ir/dynamic/number-consumers.ts` |
| What such a call answers may be missing, or NaN, if what the function returns may be | `mayBeMissing`, `mayBeNaN` in `src/ir/dynamic/missing-numbers.ts` |
| A parameter, or a variable of the module, is NaN only if it is given NaN or a missing element | `holdsNaN` there |

Reused: `callsInSight`, `passedArguments` and `returnedExpressions`, which so far only the proof before the types
(`number-parameters.ts`) asked, and `answeringFunction`. Which function a call calls (`calledFunction`) is asked there too.

**Acceptance:** every program answers what the JS engine does; no program of the byte-identity corpus changes; the
programs are faster.

## Result

Best of 8 runs, WasmGC, shared 4-core cloud machine, Node 22.24.0, 2026-12-24, on top of #9107:

| Program | before | after | V8 |
|---|---|---|---|
| lpm-trie-router | 10.6 ms | 1.3 ms | 0.7 ms |
| dpll-cnf-sat | 5.0 ms | 2.3 ms | 1.3 ms |

cuckoo-hash-table has no general object any more either, at about the same speed. All 198 programs answer right; their
time divided by V8's, geometric mean, is 3.2x (3.3x before, same hour).

Left: terrain-components compares two elements that may each be missing or NaN, which one number cannot tell apart.

## Checks

- `tests/issue-9121-returned-elements.test.ts`, on both backends. Each step broken on purpose fails tests, but for a
  function that may end without a value: its type says so first.
- 805 programs of the byte-identity corpus: no difference from the base.

## Review

One review by an agent with fresh context: correctness YES (125 programs by hand and about 1,700 random ones, no
difference from the JS engine), quality NO. Fixed: a function over its size budget, a needless condition with a wrong
reason, a cast, a step written twice. The fixes had no second review.
