---
id: 8464
title: "The arguments object of object-literal methods and of functions with a non-simple parameter list"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: easy
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [7717, 7926, 8151, 8229, 8383]
assignee: "ttraenkler/session-e"
---

# Two owners of an arguments object the Prepared path refuses

1. A function with a default, a pattern or a rest element that uses `arguments` as an object ("arguments object beyond
   arguments.length"). Its object is the simplest one: no index is mapped to a formal (§10.2.11 step 22).
2. An object literal's method or accessor that uses `arguments` at all ("arguments.length outside its function's entry
   prologue"). It is a sloppy or strict function like any other; its closure is lowered by the code that lowers a
   function expression's.

## Implementation Plan

### Measurement

A syntax census of `test262/test` without `staging` (2026-12-22) lists the files where a non-generator, non-async
function of one of the two kinds names `arguments`. Together with every file of `language/arguments-object` and
`language/rest-parameters` that is 353 files; the table under Result is their run on this branch's base and with the
change.

### Target structure

- `src/ir/analysis/ast-scope.ts`: `hasArgumentsFrame` states once which functions' entries can take their arguments;
  the four tests for "declaration or expression" (`mappedArgumentNames`, `argumentElementKey`, `readsOwnArgumentsEntry`,
  `functionArgumentsFrame`) ask it. `mappedArgumentNames` maps the formals of a simple list and none of another, and
  looks for escapes in the parameters too, where a default can name `arguments`.
- `src/ir/objects/source-plain-objects.ts` asks the same predicate for the realm's arguments objects.
- No new lowering: the entry already passes "unmapped" to the object's constructor for such a list
  (`argumentsUnmapped`, #7926), and the closure entry is the function expression's.
- PR 8314 (#8229) widens the same tests to constructors and class methods. Whichever lands second adds its owners to the
  one predicate.

### Acceptance criteria

- Count, elements, object, mapping and `callee` agree with node for both kinds, in sloppy and strict code.
- JS-environment output is byte-identical.
- Quality: one predicate instead of four copies; no arm of its own for either kind.

## Result

Two test rows pinned what this lifts and now compare with node: a getter's `arguments` (`issue-7562`) and `arguments`
as an object beside a rest parameter (`issue-8383`).

Standalone, `TEST262_COMPILER_PATH=ir`, honest oracle, pool size 1, 2026-12-22, base the head of PR 8426
(`570612cb0b`), 351 rows of the 353 files:

|                 | Before | After |
| --------------- | ------ | ----- |
| pass            | 111    | 122   |
| compile error   | 202    | 182   |
| fail            | 38     | 46    |
| compile timeout | 0      | 1     |

Eleven files turn green, none that passed fails: 5 with a list that is not simple
(`ThrowTypeError/unique-per-realm-non-simple.js`, `arguments-object/unmapped/via-params-dstr.js` and `via-params-rest.js`,
`rest-parameters/no-alias-arguments.js`, `expressions/function/params-dflt-args-unmapped.js`) and 6 methods (4
`arguments-object/meth-args-trailing-comma-*.js`, `method-definition/params-dflt-meth-args-unmapped.js`,
`params-dflt-meth-ref-arguments.js`). 13 files of `built-ins/Iterator` (`concat`, `zip`, `zipKeyed`) get past this refusal;
12 stop at built-ins the realm does not have, and `zip/padding-iteration.js` runs into the runner's 10 s
compile limit on the measuring machine, also alone (its three siblings in `zip` took 9.8 to 11.3 s there); `Iterator.zip` is missing
for it too.

Still refused, as before: `arguments` in an arrow nested in such a function, a generator expression's or an async function's
`arguments`, a direct `eval` or a `with` beside it, a class member's (#8229).
