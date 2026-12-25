---
id: 9164
title: "String.prototype.normalize of a value without a type, where the form changes nothing"
status: done
sprint: current
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: low
task_type: implementation
area: ir
language_feature: string
goal: ir-full-coverage
related: [1541, 9038, 9144]
loc-budget-allow:
  # 2026-12-24: +1, the row of the method in the list of native String methods, as its siblings have.
  - src/runtime/contracts/native-realm-catalog.ts
test: tests/issue-9164-string-normalize.test.ts
---

# #9164 — `normalize` of text that is already normalized

## Problem

`text.normalize("NFC")` where nothing says that `text` is a string stops the
program: "call through a value of a built-in the realm cannot call". Node's own
`util.inspect` normalizes every entry of an array with more than six entries to
measure its width, so on js2 it could not print one (#9038).

## Implementation Plan

- `src/ir/program/dynamic-string-normalize.ts` (new, beside its siblings
  `dynamic-string-pad.ts` and `dynamic-string-well-formed.ts`): the conversions
  and the RangeError of §22.1.3.15, then a scan. A text whose code units all
  lie below the first one the form can change (NFC U+0300, NFD U+00C0, NFKC and
  NFKD U+00A0) is its own answer. Any other text aborts by name: a wrong answer
  is worse than a stop.
- One row in `string-method-algorithms.ts` and one name in the catalog.
- `namesOwnKey` (`source-plain-objects.ts`) counts `normalize` among the names
  that are common as plain keys, so a class with its own method holds none.
- Reuses `unlessUndefined`, `codeUnitAt`, `indexSearch` and `positions`; no new
  helper.
- Left out: the Unicode tables. The ordinary pipeline has them
  (`src/codegen/normalize-native.ts`, about 30 KB); moving them to the shared
  runtime is #1541's subject.

## Result

`tests/issue-9164-string-normalize.test.ts`: each form up to its last unchanged
code unit, the default form, the conversions' order and the errors agree with
Node; a text the form may change stops the program.

Fresh-context review: no wrong answer (all code units and pairs below each bound
checked in Node); its findings are fixed: the result is known to be a string,
the scan uses `indexSearch`, the test names the stop it expects.
