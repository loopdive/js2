---
id: 8950
title: "Prepared IR path: every kind of function answers its text"
status: done
completed: 2026-12-24
assignee: ttraenkler/session-temporal
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: function-to-string
goal: ir-full-coverage
sprint: current
related: [8327, 8631, 8853, 8167, 8908]
---

# #8950 — Every kind of function answers its text

## Problem

`String(class {})` ends in the run-time abort on the Prepared path. So does the text of a method, an accessor, a
generator method, an async generator and a bound function: a function object keeps its text only for function
expressions, arrows and plain or async declarations (`emitFunctionObjectInit`). In CI's full IR run 51537882920
(2026-12-24, branch of #8908) this fails two Temporal files (`String(Temporal.Instant)`) and about 40 files under
`built-ins/Function/prototype/toString`.

Found on the way: in a program that derives a class and never names `Object`, every conversion of an object to a
primitive aborts (`class A {} class B extends A {}; new B() + ""`). The derived class's `super(…)` tests its parent
for `Object`, so the realm holds the root with its `valueOf`, but ToPrimitive tests for that method only where the
program names `Object`.

## Implementation Plan

- `src/ir/functions/function-source-text.ts` (new): the one answer to "which text does this function keep", for every
  `FunctionObjectSource`: from its first token after `static`, `export` and `default` to its end. A function of a realm
  library is a built-in and keeps the NativeFunction text. `sourceTextUnder` and the list of kinds in
  `emitFunctionObjectInit` go.
- `seedBoundFunction` seeds a bound function with the NativeFunction text, the same way a source function gets its own.
  A program that reads no text drops a source function's (`dropUnreadSourceTexts`).
- `conversionMethods` tests the root's `valueOf` and `toString` where the realm may hold them: also in a program that
  derives a class.
- `targetPrototype` links the bound function of `Function.prototype.bind.call(Function.prototype)` to the root. It aborts
  on main in a program with a `catch` (`issue-7560-bind` fails there).

Accepted when the texts agree with node, no sampled test262 file is lost, a program that reads no text does not
change, and a review finds no duplicated or misplaced code.

Not here: `Function.prototype.bind.call(Function.prototype)` in a program that neither names `Object` nor derives a class,
which aborts or leaves the bound function %Function.prototype% (so its text is a function's, not `[object Function]`);
its `instanceof Function`, which answers true; ToPrimitive of a proxy (10 files); and functions made from text at run time (5 files).

## Result

- `tests/issue-8950-function-source-text.test.ts`: the texts of all kinds, bound functions, and the conversions in a
  program with a derived class agree with node.
- 996 test262 files (all top-level class files, `Function/prototype/{bind,toString}`, 260 random ones of class elements,
  `Reflect`, `Object/prototype`, `super`, addition and templates): 887 pass, 49 of them new against main's run of
  cbb0964c, none lost. Both Temporal files pass.
- Two older tests asserted the abort of a bound function text (`issue-7560-bind`, `issue-8631`); they assert the new
  answer, and the abort of a TypeScript function, now.
- Size: a program without classes, methods, accessors or bound functions is unchanged; one with a
  small derived class grows by 640 bytes of 61,551. The texts cost most where one `+` of a dynamic value may read them:
  40 classes of 190 characters each and `console.log("n=" + …)` grow from 105,695 to 136,564 bytes (gzip 33,690 to
  36,506), because a method's text stands in its class's text and alone. Plain functions had this cost already.
- Review by an agent with fresh context: about 80 programs compared with node, no wrong answer. Its size finding is the
  line above, its other findings are fixed or named under "Not here". A decorated member would keep its decorators in the text; the compiler refuses decorators today.
