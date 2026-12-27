---
id: 9734
title: "Prepared path: code for the texts that reach eval and Function through a value"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9378, 9218]
related: [9264, 9573]
---

# `eval` and `Function` called through a value

## Problem

On main 0a88fdf50a (2026-12-26) 54 staging files of test262 end the program because a text for `eval` or a constructor of
functions is made at run time. In about a dozen of them the texts are known, but the call does not show that it calls
`eval`: `object.run(text)`, `eval.apply(null, [text])`, `texts.map(eval)`, or a call in the text of another function
(`Function("GeneratorFunction('yield')")`). The rewrite puts code in place of a call, so such a call had none.

## Implementation Plan

- **Reuse `realm/realm-code-text.ts` (#9218).** The realm's `%eval%` and its constructors of functions already ask a
  function at the end of the Script, `__js2wasm_realm_code`, for the code of a text, in programs that make realms. Give
  every program of one script that function where a trial run saw a text reach one of them through a value. The new
  module `eval/value-texts.ts` makes the arms; the code of a text is what `inlinedText` and `function-at-script-start.ts`
  write already, for code in the global scope (`TextKind` `"value"`).
- **The trial run (`eval/trial/`)** follows `call`, `apply` and `bind`, says whether the call of the source or something
  that it calls passes the text (`isInner`), and runs the code of the texts it sees, so that texts in texts are found.
- **`eval/script-stores.ts`:** stores inside the functions of a sloppy text of a strict program too; such a function
  answers the text it had (`textMark`).
- A text without code still ends the program, now at `__js2wasm_unknown_realm_code`, for a direct eval as for any other.
- Quality criterion: no second way to run a text; one place for the end of the program; `placeOfMark` shared by its two
  users.

## Result

Measured on 2026-12-26 on main 0a88fdf50a with this change, with the runner of `tests/test262-chunk-dynamic.test.ts` on
the IR path.

- Ten more staging files pass: `eval/exhaustive-fun-strictcaller-indirect-normalcode`,
  `eval/exhaustive-global-strictcaller-indirect-normalcode`, `async-functions/await-in-arrow-parameters`,
  `expressions/destructuring-pattern-parenthesized`, `global/eval-01`, `global/eval-02`,
  `global/eval-native-callback-is-indirect`, `global/parenthesized-eval-is-direct`, `generators/runtime`,
  `regress/regress-383682`.
- Of 3,948 test262 files that name `eval` or `Function`, the written program differs from main's for 39. None of those
  that passed on main fails.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.
- `tests/issue-9734-eval-as-a-value.test.ts` compares with Node: values, `call`, `apply` and `bind`, callbacks, invalid
  texts, strict programs, constructors in texts, the program's own `eval`, and `with`.

Also corrected: in a `with`, names that js2 made asked the object, which a proxy could see
(`isPrivateName` in `eval/written-names.ts`); a direct eval in a `with` of another text ran in the global scope.

Left open: programs that make realms get no such function (another realm than the script's may get the text), nor does one
with a direct eval that stays unwritten, such as `eval(await text)`.
