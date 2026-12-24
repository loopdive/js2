---
id: 9100
title: "Prepared IR path: the arguments object of a class's async methods and generators, and arguments as a name"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
complexity: S
feasibility: medium
reasoning_effort: low
task_type: implementation
area: ir
language_feature: arguments, class
es_edition: multi
goal: ir-full-coverage
related: [7489, 7562, 8135, 8229, 8885, 8900]
depends_on: [8885, 8900]
assignee: "ttraenkler/claude-args"
origin: "Project lead, 2026-12-24: move what the old direct codegen can do and the Prepared path cannot onto the IR"
---

# #9100 — `arguments` in a class's async methods and generators, and as an ordinary name

## Problem

Measured on main 26ca525146 (2026-12-24, IR path, standalone, test262 runner): all 31 files of the lane fail.

| Files | Cause |
|---|---|
| 16 | a class's async method uses `arguments`: the class is refused |
| 2 | a class's generator method writes `arguments[0]` |
| 5 | `arguments++` or `arguments = 1` outside every function |
| 5 | a function that declares a function named `arguments`, in its body beside a default that reads the object, or in a block |
| 2 | `arguments.callee.caller` must be the caller, or `undefined` |
| 1 | `with (arguments)` |

## Implementation Plan

No new mechanism: #8885 lets a class member's entry build an unmapped object, #8900 lets a frame carry the object an entry
built. What is left are rules that keep the two apart, and a scope walk with two modes.

| Step | Where |
|---|---|
| every method and accessor of a class has the class frame; `generatorArgumentsMethod` goes | `hasClassArgumentsFrame`, `analysis/ast-scope.ts` |
| one walk to the scope that binds a name: a function that is no arrow binds `arguments`; the walk's second mode and its second cache go | `bindingScope`, `scopeNames` |
| only a parameter named `arguments` keeps the object away; a function of the name binds it in its block or body, not in the parameters | `argumentsObjectOwner` |
| a method's computed name is code of the function around it | `isArgumentsObjectScope` |
| `with` no longer keeps the entry from building the object | `mappedArgumentNames` |
| `arguments` outside every function is unbound, or the global a sloppy write creates | `bindingFacts`, `scriptVarProperties` (`src/ir/realm/`) |
| one test, `hasArgumentsFrame`, says that a function has an arguments object: every one but an arrow | `analysis/ast-scope.ts` |
| the walk over the uses says whether it passed an arrow, so a method's computed name is not taken for one | `argumentsUsePlan` |
| `arguments.length` in a `with` body is an ordinary property read | `argumentsLengthRead`, `functions/arguments-object.ts` |

**Old code looked at.** `src/codegen/generator-param-writeback.ts`, as in #8900: nothing to copy, since the frame carries
the object itself.

**Code quality.** The change removes more code than it adds in `ast-scope.ts`, adds no second way to build or read the
object, and no member kind has a rule of its own.

**Acceptance.** The root test prints as node does; no guard file is lost; other programs keep their bytes.

## Result

Measured 2026-12-24, IR path, standalone; base is main 26ca525146.

| Files | Main | This change | Lost |
|---|---|---|---|
| the lane's gap (31) | 0 | 28 | 0 |
| the lane's guard (90) | 90 (the list's definition) | 90 | 0 |
| 212 more: one in three of a sample with `arguments`, and `with` statements | 187 | 199 | 0 |

All 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.

**What is left of the gap.**

- `language/arguments-object/10.6-13-a-2` and `-3` call `arguments.callee.caller`. #7489 decided that a sloppy function's
  own `caller` is always `null`, as V8's is without a sloppy caller. The files need the active caller, or `undefined`.
- `S13.2.2_A18_T1`: the function compiles now, and the run aborts where the script reads the global object for a key the
  realm does not model.

**Limits.** Each is a refusal by name or the run-time abort, none a wrong answer:

- `arguments` beside a direct `eval`;
- a binding that is written and that an arrow names;
- a labelled function named `arguments` in a function;
- `arguments` in a computed name of an object literal or a class outside every function, once the script has made it a
  global: `arguments = 1; var o = { [arguments]() {} };`;
- a read of the global that `this.arguments = v` made, in a `with` body;
- `globalThis.arguments = v` and then `arguments`: refused for every name, not only this one.

`const arguments = 1; (function () { arguments = 2; })();` throws here and on main; node does not.

Node lets a block's function named `arguments` replace the object; test262 (B.3.2.1 step 2.a.ii) does not, and the
Prepared path follows test262. Two rows of #7562 pinned node's answer.

## Tests

- `tests/issue-9100-arguments-of-class-frames.test.ts`.
- `TICKS` (`tests/helpers/prepared-print-agreement.ts`) printed `undefined:undefined` for a promise of an array, so rows of
  #8900 compared nothing there. It prints the elements now, and those rows still agree with node.
- Rows of #7562 and #7961 pinned refusals and an abort that are gone.
