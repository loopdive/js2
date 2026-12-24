---
id: 8928
title: "`parseInt` / `parseFloat` read as values, and `toString` of a number in a program that names no `Number`"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
language_feature: Number
goal: npm-library-support
sprint: current
horizon: s
es_edition: ES5
related: [7653, 7697, 8186, 8906]
assignee: "ttraenkler/npm-corpus"
origin: "#8906's cause table"
loc-budget-allow:
  # 2026-12-24: twelve lines of the catalog's own data, the two functions' rows, properties and selectors.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8928 — Number conversions as values

## Problem

Three causes from #8906's corpus stop a package at the same place, a number turned into text or back:

| program | before |
| --- | --- |
| `const f = Number.parseInt; f("7")`, `xs.map(parseInt)` | refused or stopped: the realm holds no such function |
| `(i * 7919).toString(16)` without an array and without `Number` | stops: "needs Number.prototype's properties" |
| `Math.random().toString(36)` (redux) | stops: a fraction the formatter cannot print (#7653) |

## Implementation Plan

- **One list of functions.** `NUMBER_STRING_FUNCTION_NAMES` joins the URI and Annex B names in
  `src/shared/contracts/realm-string-functions.ts`; the catalog, the caller, the prototype keys and the requirements
  read `REALM_STRING_FUNCTION_NAMES`. The separate list of "held" names goes, and so does the special `%Number%` row of
  `realm-unlisted-members.ts`.
- **One algorithm.** `heldStringFunction` (`src/ir/program/builtin-method-algorithms.ts`) runs the parsers; the radix
  takes ToInt32 from `dynamic-number-steps.ts`, where `Atomics`' private copy moves.
- **Number.prototype held where a number is printed.** `printsNumber` (`src/ir/objects/source-plain-objects.ts`): a
  `toString` called with a radix, or read off a value the checker types as a number (`readsNumberMember`, next to the
  other member questions in `source-member-owners.ts`). `o.toString()` of anything else holds nothing new, because the
  prototype costs about 23 KB.
- **V8's digits** in the shared formatter: #7653, in the same pull request, because redux needs both.

Acceptance: the cases of `tests/issue-8928-number-conversions-as-values.test.ts` agree with Node; no call of the corpus
is lost; `String(integer)` is no slower.

Quality: no second list of names, no second ToInt32, no guard in front of the formatter.

## Result

The corpus of #8906 on this branch (`251ba16bf`, 2026-12-24, main `7fadac3a4` merged): 81 of 134 packages have every
call right, was 73 on main `93444e9a1`; 167 of 264 calls, was 148; no call lost. The gain includes what main gained in
between (PR 8532). This change's own: redux, color-convert, color-string, ansi-styles, dot-prop.

Held where the program spells `parseInt` or `parseFloat` other than in a planned call: about 3 KB, also for a string
`"parseInt"`, which a computed read may use.

Not covered, all as before this change:

- `const o = { parseInt }`: a shorthand property reads no global function as a value (`{ escape }` neither).
- `globalThis.parseInt(…)`: the global object holds none of these functions (#8679).
- `function f(x) { return x.toString(); } f(5)`, untyped and without a radix, in a program without an array.

2026-12-24, after the merge queue's `tests/issue-8839-type-view.test.ts`: the type view (`scripts/lib/type-view/observe.mts`)
kept the types of js2's own library functions under the program's positions. One of `number-format.ts` lay on the name
`cell` of `report.ts` and gave it the type `number`, though it holds a string. The view now takes the program's nodes only;
main with that change counts the same 49 and 19.
