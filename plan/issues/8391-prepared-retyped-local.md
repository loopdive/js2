---
id: 8391
title: "Prepared: a local created with a primitive and later stored another type widens instead of aborting"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
goal: ir-full-coverage
related: [7337, 7687, 8049]
---

# A local's storage also joins stores of another known type

External report: https://github.com/loopdive/js2/issues/7077, whose re-check was deferred to the IR path.

## Problem (measured 2026-12-22, main 00ff8cef27)

The reported programs print `one`, `0ab`, `one` on the ordinary pipeline since #7337. On the Prepared path the
module-level bindings work, and the function-level one aborts its function at run time:

    function f() { let y = 1; y = "one"; return y; }
    // ir/from-ast: assignment to "y" (f64) got string in f

`source-dynamic-locals.ts` (#7687, #8049) widens a local for a later store of the dynamic value only; a typed store
of another type was left refused. Of 14 one-function probes, 2 returned node's answer.

## Implementation Plan

- `src/ir/dynamic/source-dynamic-locals.ts`: one more fact per local, `retyped`, next to `slotlessRewritten`. No new
  resolver hook: from-ast already asks `localNeedsDynamicCarrier`.
- `storeRetypesPrimitive` in `src/ir/modules/heterogeneous-module-bindings.ts`, beside `assignmentWidens`, decides it
  over the program's oracle and the existing write enumeration (`identifierWriteFact`, `identifierWriteTag`); the
  provenance passes it in. That module already queries the oracle: asked from the locals' module, the question added
  two `ir->checker` edges to the import-cycle ratchet. A union answers by its parts: `c ? "a" : "b"` stores a string,
  `c ? "one" : 2` may. `any` is no evidence, because the locals' fixpoint answers it.
- `src/checker/oracle.ts`: `jsTagsOfFact`, beside `jsTagOfFact`. `staticJsTypeOf` keeps answering `mixed` for a
  union, because the frozen emitter relies on it.
- `mixed-assignment-carrier.ts` asks a similar question for the frozen emitter's locals
  (`bindingHasCrossDomainAssignment`). The IR must not import codegen, and that answer does not look into unions.
- Code quality: no second write enumeration, no second mapping from a type to its tag, no program-wide question.

## Acceptance Criteria

- [x] The function of the report, `+=`, Boolean, object, branch, copy and loop stores agree with node, without an
      abort body; `typeof` of the call's result is `"string"`.
- [x] The same for a store, or a first value, the checker types as a union (conditional, `||`, `&&`, nullable).
- [x] A local whose stores all keep its first type stays in its typed slot, also through `c ? 3 : 4`.

## Result

13 of the 14 first probes return node's answer, and so do the 12 union programs the review added. Regression test:
`tests/issue-8391-prepared-retyped-local.test.ts`. Measured 2026-12-22 against the `main` merged into the branch: the
805 programs of `check:prepared-bytes` compile to identical bytes. The 7337, 7354-d1, 7687, 7831, 8049 and 8135 suites
pass, except two assertions of `tests/issue-7687-local-storage-join.test.ts` that expect an `externref` slot where
clean `main` also gives `anyref`; its header still describes a store of another known type as refused.

## Not covered

- A local stored the result of a function that itself retypes a local (`n = other()`) is refused with
  `(f64) got dynamic`: only the program shows that result is dynamic. Same on main.
- A read the checker narrows to one type, of a local created with several
  (`let u = c ? "a" : 1; let y = 1; if (typeof u === "number") y = u;`), is refused with `(f64) got dynamic`: `u` lives
  in the carrier, but its fixpoint answer looks only at the operands of its initializer. `jsTagsOfFact` of the
  initializer has the answer. Same on main.
- A binding element (`let [a] = [1]; a = "s"`): the resolver's question takes a variable declaration. Same on main.
- A local created with an object and later stored a primitive (`let o = { a: 1 }; o = 5`). Same on main.
- A nested function declaration that writes a local of its parent (`let a = 1; function w() { a = 2; } w();`) is
  refused with `assignment to undeclared identifier`, whatever the type stored. Same on main.
- `typeof f()` on the ordinary pipeline folds to `"number"` for the report's `f` (`typeofFold`,
  `src/codegen/typeof-delete.ts`). That emitter is frozen, so it is recorded here, not changed.
- Without `skipSemanticDiagnostics`, a single-file `.js` compile rejects the report's program with TS2322
  (`HARD_TS_DIAG_CODES`, #1927), which is the existing policy.
