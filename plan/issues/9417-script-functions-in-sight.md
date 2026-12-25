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
3. Read a sloppy `this`. Such a function is called through its value, whose parameters are
   dynamic.
4. Give two parameters one name. The checker gives both one symbol, whose type is the first
   one's, while the name means the last.
5. Declare a function in a block of a function. Sloppy code also gives it a `var` of that
   function. The checker reads every file as strict code and takes the name for one further
   out. `hidesNameByBlockFunction`, beside the list, finds that with `annexBBlockFunctions`; no
   function of the program counts then.

3 to 5 came from 110 small programs that were run in Node, on main and with the change: each
gave a wrong answer or a refusal before its condition was added.

**Acceptance criteria**

- `fib(35)` as a script is as fast as in a module.
- Every program of the test that reaches a function another way answers as in Node.
- No test262 file of a sample over scripts with functions changes its verdict.
- Code quality: no second list of functions, no second walk for member names.

## Result

- `fib(35)` as a script: 29 ms on linear memory, 31 ms on WasmGC (270 and 330 ms before).
- 1,446 test262 files (all 746 scripts of the picked directories that declare a function at the
  top and call it, and 700 spread over the rest): 1,255 pass, 72 are skipped. The other 119
  stop on main in the same way.
- Compile time of `crypto.js` and `raytrace.js` of Octane as scripts: unchanged. Their code is
  unchanged, too (see below).

## Not covered

A script in which `this` is more than the object of a member access, such as a method with
`return this`, keeps its functions dynamic: in sloppy code that may be the global object. In a
class it can be that only through `call`, a member of the global object or a getter on
`Object.prototype`, so a finer question would let such scripts in.
