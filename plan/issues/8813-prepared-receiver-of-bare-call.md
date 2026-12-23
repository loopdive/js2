---
id: 8813
title: "Prepared path: a function that reads `this` and is called by its bare name refuses a Module and stops a Script"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: feature
area: ir
language_feature: this-binding
goal: ir-full-coverage
sprint: current
parent: 7354
related: [7372, 7526, 7737, 8143]
---

# The receiver of a call by a bare name

## Problem

```js
function checkResult(dens) {
  this.result = 0;
  for (var i = 0; i < 100; i++) this.result += dens[i];
}
checkResult(values);
```

Such a call passes no receiver (§13.3.6.1): `this` is the global object in sloppy code and `undefined` in strict code.
Octane's navier-stokes checks its sum this way. Two gaps, main 553d6e0f02, 2026-12-23:

| Program | Main |
|---|---|
| a source with an `export` (a Module, or the runner's Script with an added `export`) | refused: "a direct call of checkResult installs no receiver for its 'this'" |
| a Script where only the function names the key (`this.kept = d`) | run-time stop: the global object's keys are not known |
| a Script where such a key is a `var` (`var count; … this.count`) | run-time stop |

## Implementation Plan

Both mechanisms exist; each left a case out.

| Module | Change |
|---|---|
| `src/ir/functions/function-declaration-values.ts` | a declaration that reads its own `this` and is called by name is called through its function object in a Module too (#7737 did it for a Script): the dispatcher installs the receiver |
| `src/ir/realm/global-receiver-keys.ts` (new) | the keys `this.k` names in sloppy functions that a call reaches without a receiver: by a bare name, or at once (`(function () { … })()`) |
| `src/ir/realm/script-var-properties.ts` | those keys count as spelled on the global object, like the keys of the Script's own `this` |

- By name, not by binding: an uncalled function of a called name only adds a key the global object is asked for. The run
  time still looks at the real receiver.
- A constructor that is only called with `new`, or a method, adds nothing.

Acceptance

- Correctness: the rows of `tests/issue-8813-direct-call-receiver.test.ts` equal Node.
- Size: the proving programs stay byte-identical.
- Quality: no second dispatch and no new receiver protocol.

## Result

2026-12-23, on main 553d6e0f02.

- navier-stokes compiles and its startup code runs. The first frame stops at `Math.sqrt(x)`, called through its value
  since the program replaces `Math.random`. PR 8454 (#8402) adds that call. With it merged into a scratch tree,
  navier-stokes runs and its own checksum (77 after 15 frames) holds.

Open: an imported function that reads `this` in a module without top-level code still stops, as every function value of
such a module does.
