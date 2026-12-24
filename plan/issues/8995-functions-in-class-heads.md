---
id: 8995
title: "Prepared path: functions made in the head of a class, and conversions beside a derived class"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8167
related: [8159, 8327, 8336, 7574]
---

# Functions made in the head of a class

`class M extends ((Base) => class extends Base { … })(K) {}` and `class C { [(() => "k")()]() {} }` were refused: "a
heritage that makes a function, which no unit lifts" and "a computed key that makes a function".

While its tests were written a second fault showed: with any `extends` in the program, `object + ""` stopped at run time
("a call of a built-in this program cannot call through a value").

## Measured

- Base: the daily run of all of test262 on the IR path, main `cbb0964c`, 2026-12-24. 26 files are refused for a
  function in a class head.
- The unit inventory gave such a function to the class, and a class is no unit that lifts closures. One case, a plain
  function that is itself the key of a JavaScript class (#8327), was given to the code around the class. That is where all
  of these expressions run.
- `super(…)` tests whether the parent is `Object`. This brings `Object.prototype` with its `valueOf` and `toString` into
  the realm. The survey of the program did not know that, so ToPrimitive had no arm for the two methods it then found.

## Implementation Plan

1. `src/ir/identity.ts`: where classes are values, the code around the class owns every function of its definition
   expressions. The special case `directFunctionKey` goes, and with it the parameter `hasStartup`: a class with such an
   expression always has a module initializer (`classesEvaluatedAlone`).
2. `src/ir/classes/prepared-class-refusals.ts`: both refusals go. `holds` looks into the definition expressions of a
   nested class, which run in the member it tests: a `super`, a direct `eval` or a closure over a derived constructor's
   `this` there is refused at select, as before in the member itself. A computed name runs in the function around the
   member it names (`functionRunning`).
3. `src/ir/objects/source-plain-objects.ts`: a program with a derived class reserves the family `object`.

Quality: no new module and no new case; two special cases and two refusals less.

## Result

- 22 of the 26 files pass. Open: two read the class's own name before its definition ends (#7842), one needs the source
  text of a class, one a second realm.
- 256 test262 files with `extends` or a function in a class head: 40 newly pass against the base, none lost. 18 of them
  pass through other work that landed since.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes (main `6d5c829af9`). None
  of them has an `extends`, so they say nothing about the third step.
- Every program with a derived class grows by the arms of the two conversions, also one that converts no object:
  `class G {} class F extends G {} console.log(1)` from 50,471 to 51,606 bytes (2.2 %).
- Tests: `tests/issue-8995-functions-in-class-heads.test.ts`.

## Review

A review with fresh context compared about 120 programs with Node and with main. No program printed a wrong result.
Corrected: a class with the key `[this.x]` of a method or accessor in a derived constructor was newly refused; one test
row of #8356 still expected the old refusal; a stale comment; the needless `hasStartup`; the claims above.

Open, on main alike without a function in the head: `arguments` of the member around a class, read in that class's
computed key (`class { [arguments[0]]() {} }`), fails in the lowering and not at select.
