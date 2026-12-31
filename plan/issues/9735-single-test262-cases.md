---
id: 9735
title: "test262: the single files that no other issue covers"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
es_edition: multi
goal: ir-full-coverage
sprint: current
related: [7842, 8386, 8685, 9184, 9317, 9722, 9723]
---

# #9735: Single test262 files

## Problem

The CI status report of main `ad4eeb672` (2026-12-26 07:21Z) lists 239 files of the ECMAScript editions that do not pass
on the IR path. 43 of them have a cause of their own. This issue takes 30: eleven about `eval` and tagged templates went to
the thread that works on `src/ir/eval`, `object/__proto__-fn-name.js` belongs to #9722, and
`Function/prototype/toString/built-in-function-object.js` passes on main by now.

## Implementation Plan

Each cause where its question is answered today, and no new mechanism beside an existing one.

| Files | Cause | Where |
| --- | --- | --- |
| 10 modules | a module that imports itself; one namespace through two `export *`; a default function without a name; a generator or a constant that is written; an exported async function | `module-export-resolution.ts` (`importedDeclaration`), `propagate.ts`, `arguments-object.ts`, `const-binding-writes.ts`, `function-declaration-values.ts`; the runner's `test262-fixture-graph.mjs` |
| 3 | `push`, `unshift` of a String; `indexOf` of an array that shrinks | `dynamic-array-push.ts`, `dynamic-array-splice.ts`: the special abort goes |
| 3 | `await`, `async`, `let` spelled with an escape | `misread-syntax.ts`, `node-checks.ts`, which also refuses a strict reserved word that is read |
| 2 | a class whose name the program overwrites (#7842) | `site-homes.ts` (was `template-homes.ts`): a class has a second home for the name its own code reads, as a tagged template has one |
| 3 | RegExp `compile` and `RegExp.$1` with a receiver that is not RegExp's own | the RegExp carrier keeps its [[Realm]] where the program names `compile`; `regexp-legacy-survey.ts` counts `Reflect.get` |
| 2 | writes to a name that nothing declares | `script-property-reference.ts`: the Reference is resolved before the right side |
| 1 | a RegExp count past the longest string | landed with #9738 meanwhile, which has the same rule |
| 3 | `Function.prototype`: the order of its keys, `caller`, `arguments` | `own-property-guards.ts` leaves a list of names to the kernel; `accessFunctionArguments` serves a delete; `function-text-scope.ts`: a text may return `eval` |
| 1 | a class without a name that extends `Function` | `function-subclasses.ts`: it has the name of its constant |

Quality criterion: the tagged templates' home and the class's are one module; no abort stays for what the kernel answers.

Left out: `localeCompare/15.5.4.9_CE.js` and
`TypedArrayConstructors/internals/HasProperty/abrupt-from-ordinary-has-parent-hasproperty.js`, which build on #9723.

## Result

- The files pass in the test262 runner on the IR path (main `38b896af5` merged): 28 of the 30, the two above are left.
- `tests/issue-9735-single-test262-cases.test.ts`: 15 comparisons, with node where node follows the specification.
- 805 programs of the byte comparison: the same bytes as main.

Limits. Refused: a top-level class that reads its name in its heritage or in a key while the program writes the binding.
A named stop: a sloppy function's own `arguments`; a call of `eval` as a value with a text the compiler does not see.
