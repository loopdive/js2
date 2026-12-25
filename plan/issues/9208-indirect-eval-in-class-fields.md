---
id: 9208
title: "Prepared path: an indirect eval in a class field's initializer, and one that names `arguments`"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2022
goal: ir-full-coverage
sprint: current
depends_on: [9075]
related: [8958, 9071]
---

# #9208 — Indirect evals in class fields

## Problem

With #9075, five ES2022 files named `*indirect-eval-contains-arguments*` still fail (census of its branch, 2026-12-25):
`var arguments = 1; class C { x = (0, eval)("arguments;"); }`.

- `bindsTheSameAtCall` asks only for functions between the call and the script. A field's initializer runs as a method, so
  its `this` is the instance, and `arguments` is a SyntaxError in it. The text was written into the initializer all the same.
- A text that names `arguments` was never run as a function of the script, though a script may declare that name.

## Implementation Plan

- `text-at-call.ts`: `runsInFunction` counts an initializer (`isInitializerCode`) as a function. `bindsTheSameAtCall` asks it
  for `this` and `arguments`, and `inlined-text.ts` for the object that a `var` of the text goes to: it was the instance.
- `inlined-text.ts`: the text runs at the script where the script declares `arguments` (`scriptGlobalDeclarations`).
- Both ask `containsArguments` whether the text reads the name, not whether it spells the word.

Acceptance criteria: the five files pass, none of the other `eval` files in classes is lost, no second walk over
the script's declarations.

## Result

Measured on 2026-12-25 on top of #9075 (4da20051ae), IR path, standalone, `scripts/ir-census/prepared-census.mts` with the
real harness, over 62 `eval` files of `language/expressions/class` and `language/statements/class` and six probes: the five
files pass and none is lost. Seven `*-eval-indirect.js` files fail as before; they need a second realm. The 805 programs of
`scripts/prepared-byte-identity.mts` are byte-identical. `tests/issue-9208-indirect-eval-in-initializers.test.ts` compares
with node.

Left out: a text that writes `arguments` (`(0, eval)("arguments = 2")`) in a class; #9143 runs sloppy texts that write
global names from strict code.
