---
id: 9417
title: "A number stays a number in the functions of a plain script"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: performance
area: ir
goal: performance
related: [9065, 8886, 9018, 9403]
assignee: "ttraenkler/claude"
---

# A number stays a number in the functions of a plain script

## Evidence

`function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }` with `fib(35)`, compiled on
the Prepared path from main `2ccbcec4f`, `-O4`, Node 25.9.0, best of five runs:

| written as                          | linear memory | WasmGC | the same JavaScript in V8 |
| ----------------------------------- | ------------- | ------ | ------------------------- |
| a file without `import` or `export` | 270 ms        | 330 ms | 73 ms                     |
| the same file with `export {}`      | 29 ms         | 31 ms  | 29 ms                     |

The compiler proves that a parameter without an annotation only ever holds a number (#9065)
when it sees all calls of the function. `callsInSight` answered that for modules only: a
function of a script is a property of the global object, too, so code could reach it without its
name. In a script every `n` was therefore a dynamic value, with a box for each result.

## Implementation Plan

**Target structure.** `callsInSight` (`src/ir/functions/calls-in-sight.ts`) stays the one list of
functions whose calls are all in sight. A script's functions join it under one more condition,
`isClosedInScript`. No proof and no lowering changes.

**What a script can do that a module cannot:**

1. Reach the function without its name: by code from a text, by a member of its name
   (`globalThis.fib`, any `x.fib`, the string `"fib"`), or by a computed key once the global
   object is more than the object of a member access. `sourceMayTakeScriptFunction`
   (`src/shared/intrinsic-prototype-writes.ts`) asks the facts that this module already
   collects; its list of member names now holds the strings, too.
2. Replace the function, by an assignment, a second declaration or a function in a block:
   `callReadsBinding` answers that already.
3. Read its `this`. Such a function is called through its value, also in strict code, and the
   parameters of a value are dynamic.
4. Declare a function in a block of a function. Sloppy code also gives it a `var` of that
   function. The checker reads every file as strict code and takes the name for one further
   out. `hidesNameByBlockFunction` (`src/shared/annexb-block-functions.ts`) finds that; no
   function of the program counts then, because the misread name can pass anything to any of
   them.

**What was wrong in modules already.** An independent review compared 534 small programs with
Node. Three groups gave wrong answers, and most of them do so on main in a module, too:

5. One name for a parameter and for another parameter or a function in the body
   (`function f(q) { function q() {} … }`). The object flow knows these already;
   `ambiguousDeclarations` (`object-flow/source-index.ts`) now answers for both.
6. A built-in replaced as a property of the global object (`globalThis.Math = …`), or a method
   of one deleted.
7. A built-in changed through a value that nothing is known of (`this.q = Number.prototype;
   q.toFixed = …`).

For 6 and 7 the object flow already keeps one object for all that happens to unknown values. The
first version let the built-ins read from it once some code could turn a built-in into such a
value, and listed the ways. A second review found five more ways (a key that is put together,
`Object.getPrototypeOf`, a literal `{ Math }`, a strict accessor on `Object.prototype`, a species),
so there is no list any more: an unknown value may always be a built-in or the global object, and it
inherits from `Object.prototype` (`Outside.builtIns`, `ProgramFlow.#aboveOpen`). No second model of
the global object is needed.

**Acceptance criteria**

- `fib(35)` as a script is as fast as in a module.
- Every program of the test that reaches a function another way answers as in Node.
- No test262 file of a sample over scripts with functions changes its verdict.
- What is proven in the Octane programs, and the time the analysis takes, stay the same.
- Code quality: no second list of functions, no second walk for member names, no second rule for
  names that are declared twice.

## Result

Measured on 2026-12-25, x64 cloud machine, Node 25.9.0, `-O4`.

- `fib(35)` as a script: 29 ms on linear memory, 31 ms on WasmGC (270 and 330 ms before).
- 1,446 test262 files (all 746 scripts of the picked directories that declare a function at the
  top and call it, and 700 spread over the rest), on the state before the second review: 1,256
  pass, 72 are skipped. Main passes 1,255 of them and none that the branch does not.
- About 920 programs of two reviews, compared with Node: none has a wrong answer that main does
  not give as well.
- The proven types and the struct layouts of Richards, DeltaBlue, RayTrace, NavierStokes, Splay,
  RegExp and Box2D are the same as on main, and the analysis is not slower. Crypto loses two
  proven types (a store under a computed key into an array that nothing is known of may now change
  `String.prototype`), and its code is byte for byte the one of main on both backends.
- Every fourth of the 1,446 files again on the state after the second review: none lost.
- `f.call(…)` in strict code: since #9367 a guarded read of `Function.prototype.call` no longer had the form that
  `source-closure-call-proof.ts` recognises, so it lost its shortcut (two tests of #7756 were red on main). The probe
  now tests for a built-in function first, as before, and the shortcut expects the shorter read of the parent. Since
  #9593 a built-in function may find `call` there too, where its parent is `Function.prototype`: the first test asks that.
- A script with a syntax error: `var const = 1` leaves a `var` without a declaration, and `listBindsModuleInitGlobals`
  read its first one. The compiler crashed where it should report the error. The question is now asked of the list
  (`isTopLevelStatementList`). The merge queue found it in four test262 files; the 4,456 test262 files with a syntax
  error in `language` and `annexB` were run afterwards, two fail, and they fail on main too (`import.defer`).

## Not covered

`String.prototype[Symbol.search]` replaced and then called for a text as the pattern: the object
flow does not follow that, on main either.

A method of the global object can give that object back: `this.valueOf()[k]`. Reading a computed
property of it stops today on both backends. Whoever adds that read has to let
`sourceMayTakeScriptFunction` see it.

A script in which `this` is more than the object of a member access, such as a method with
`return this`, keeps its functions dynamic: in sloppy code that may be the global object. In a
class it can be that only through `call`, a member of the global object or a getter on
`Object.prototype`, so a finer question would let such scripts in.
