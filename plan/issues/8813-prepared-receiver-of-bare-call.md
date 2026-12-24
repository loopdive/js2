---
id: 8813
title: "Prepared path: a function that reads `this` and is called by its bare name refuses a Module and stops a Script"
status: done
created: 2026-12-23
updated: 2026-12-24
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

| Module | Change |
|---|---|
| `src/ir/functions/receiverless-calls.ts` (new) | the one census of the declarations a call by name reaches (by checker binding), the functions such a call or a call at once reaches, and the module functions whose `this` is always `undefined` |
| `src/ir/functions/function-declaration-values.ts` | takes that census instead of collecting its own. In a sloppy module (the runner's added `export`) a declaration that reads `this` and is called by name gets a function object, as in a Script (#7737), so the dispatcher installs the receiver. Only when each such declaration can have one: otherwise the program compiles as before |
| `src/ir/functions/this-binding.ts` | `this` in a strict module function without a function object is `undefined`, the value it has at the module's top level: only direct calls reach it, so it needs no receiver, no function object and no top-level code |
| `src/ir/realm/script-var-properties.ts` | the keys named on the `this` of a sloppy function that is called without a receiver (`this.k`, `"k" in this`, `Object.hasOwn(this, "k")`) count as spelled on the global object |

A constructor only called with `new`, a method, or a function that shares a called function's name adds no key.

Acceptance

- Correctness: the rows of `tests/issue-8813-direct-call-receiver.test.ts` equal Node.
- No program that main compiles is refused.
- Size: the proving programs stay byte-identical.
- Quality: one census of calls by name, no second dispatch and no new receiver protocol.

## Not covered

A function that names a key of the global object only through its own `this`, and that is reached without a receiver by
another route. Measured 2026-12-23 against main 179b35d1bd: each row ends exactly as on main, none gives a wrong value.

| Route | Outcome |
|---|---|
| through another variable: `var h = f; h()`, `var m = o.m; m()` | run-time stop |
| as a callback: `each(function () { this.k = 2; })`, `[1].forEach(…)` | run-time stop |
| `f.call(null)` | run-time stop |
| returned or chosen: `make()()`, `var f = c ? function () { … } : null; f()`, `(0, f)()` | run-time stop |
| stored into an undeclared name: `g = function () { this.k = 2; }; g(); k` | refused: `k` is not in scope |
| a `var f = function () { … }` beside a `function f() {}` of the same name | refused: `k` is not in scope |
| a tagged template at top level | refused: the expression kind |

Such a key works when the Script also spells it on the global object (`this.k` at top level, or a `var k` it reads
there). Covering these routes needs the flow of function values, not this syntactic census.

In a sloppy module, a function that reads `this` and has a typed parameter, or whose module has no top-level code, can
have no function object. It behaves as on main: it stops when it is called, or the program is refused if it also holds
function values.

A function read as a value from a module without top-level code is refused, as on main. So is `ns.f()` of a function
that reads `this`.

## Review findings (2026-12-23)

| Finding | Change |
|---|---|
| T1: programs refused that main compiles | the function object is optional in a module (`supportsModuleHome`, for all such declarations or none: one alone would make the program hold function values, which refuses a direct call of the others). Strict module functions need none, and now equal Node where main stopped |
| T2: keys matched by spelling | matched by the checker's binding |
| T3: second census of calls by name | one, `programCallsByName` |
| T4: uncovered cases | assignment, `f?.()`, `in` and `Object.hasOwn` fixed; the rest listed above |
| T5: second ancestor walk, repeated key logic | `globalFunctionThisBinder` answers both questions with one walk; `spell` adds a key |

## Second review (2026-12-23)

| Finding | Change |
|---|---|
| C1: a program main compiles is refused (a strict function with a direct eval beside a sloppy one) | fixed: a declaration needs its receiver bound exactly when it is called by name, reads `this` and `hasUndefinedReceiver` does not cover it. A nested function declaration, which always has a value, no longer counts |
| C2: the census is program-wide, main analyses each part apart (#8373) | `programCallsByName` answers per part of the program (`programParts`); the test with a realm library fails with a program-wide set |
| C3: `this` in a nested class's computed key or `extends` | fixed: `ownThisBinder`, the inverse of the walk that finds a function's own `this`, answers `planTopLevelThis` and `globalFunctionThisBinder`, whose two own walks are gone. Such a key and `extends` at a Script's or a Module's top level, which main refuses, now equal Node too. `tests/issue-7713-prepared-script-symbol.test.ts` pinned that refusal for an escaping `this`; its five programs now behave as `var g = this` does: they equal Node, and a write of the global `Symbol` through the alias stops |
| C4: one generator turns the function objects off for all | fixed: `hasOwnHome` names the declarations that have a home whatever their receiver, and those do not count against the others |
| C5: 9 and 7 positional parameters | `ScriptVarPropertyInput` and `DeclarationValueFacts` |

Still as on main: in a graph of several modules a generator has no function object (`supportsModuleHome`), so its call stops
there, and a sloppy function beside a called generator that reads `this` is refused. An async function that reads `this` and
is called by name also has none there. `q` of the C1 program itself stops when it is called: its eval has no lowering in a module.

## Result

2026-12-23, on main ff23559ea2.

- `scripts/prepared-byte-identity.mts`: 805 of 805 proving programs byte-identical to main.
- navier-stokes compiles, initializes, runs a frame and tears down.
- `tests/issue-7354-c2-this.test.ts` pinned the run-time stop of such a call; it now compares the call with Node.
