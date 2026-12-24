---
id: 8949
title: "IR: a direct eval in a class whose literal text is a SyntaxError throws it"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: classes, eval
es_edition: ES2022
goal: ir-full-coverage
related: [7363, 8134, 8336, 8385, 8907]
assignee: "ttraenkler/claude-es2022"
origin: "Project lead, 2026-12-24: push the test262 score of ES2020 and ES2022"
---

# #8949 — Eval errors in classes

## Problem

In CI's IR run of `cbb0964c` (2026-12-24), 110 open ES2022 files stop at "class C has a direct `eval` call". In most of
them the text never runs: PerformEval (§19.2.1.1) rejects it with a SyntaxError, because it names `arguments` in a
field's initializer, calls `super()` where the caller has none, or reads a private name that no class around it declares.
Two of these rules were in no check, and the class value path refused every direct `eval`, rejected ones included.

## Implementation Plan

- `src/frontend/eval/early-errors.ts`: the caller's capabilities gain `arguments` (false in a field's initializer) and
  `declaresPrivateName` (AllPrivateIdentifiersValid). An element's computed key takes those of the code around the class,
  and a static block those of a method; both were wrong before.
- `containsArguments` had its own walk in `compiler/early-errors/predicates.ts`. It moves to
  `src/shared/identifier-positions.ts`, next to `isPropertyKeyName`, over the shared walk `forEachOwnScopeUse`; the
  second walk for `arguments` in static blocks (`checkClassStaticBlockReservedNames`) goes. A reserved word as the key of
  a binding pattern (`var { static: x } = o`) is no identifier in strict eval code either.
- `prepared-class-refusals.ts` refuses only a direct `eval` that may run its text (`rejectsLiteralEvalText`).
- `deadcode-elide.ts`: a member access by a private name (`this.#m()`) does not hand out the global object. It kept the
  test262 runner's unused `$262` alive, whose `evalScript` is a direct `eval` of any text.

### Acceptance criteria

- The files whose eval text is a SyntaxError pass; no other class file is lost.
- Quality: one walk for ContainsArguments, and one place for what a caller licenses.

### Not here

A valid text (`new.target`, `super.x`, `this.#m`) runs in the caller's scope, which is a step of its own.

## Result (2026-12-24)

Of the 116 class files whose name says that the text is an error, 104 pass, each run alone on the IR path. The other 12
have a valid text after all (`new.target` in a field), which issue 8949 leaves out: "Reach 100% test262 on IR path"
builds it. Which texts are rejected agrees with node for every row of `tests/issue-8949-eval-errors-in-classes.test.ts`.
