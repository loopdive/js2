---
id: 8670
title: "The description of a realm says what it holds, not where the program uses it"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
parent: 8374
related: [8374, 8635]
---

# The description of a realm says what it holds, not where the program uses it

Fourth preparation for the program image (issue 8635).

`NativeRealmDescription` carried the program's list of object uses, and nine places of the backend searched that list to
decide what to reserve: collections, promises, the parts of a RegExp match, mapped `arguments` objects, error constructors and
others. A compiled library has to hold more than its own text uses, and a program linked to it takes the library's realm. With
the decisions spread over nine searches of a list of occurrences, neither can be said in one place.

## Implementation Plan

Everything the backend looked for is which operations occur and which built-ins are read by selector. So:

- `src/ir/program/native-realm-requirements.ts`: the description gets `features` and `intrinsicSelectors`, each entry once, next
  to `intrinsics` and `restrictedFunctionAccessors`. `objectUses` leaves it. The four decide which resources a realm reserves.
- Backend: the searches read those. The two in `native-builtin-functions.ts` and `native-object-descriptors.ts` for mapped
  `arguments` objects become one input, `mappedArguments`.
- What concerns single occurrences reads `access.uses`, where they come from: the call bindings
  (`planNativeSourceObjectSetup`) and the hint for large prototypes (`hasLayoutOpportunity`), which reserves nothing.

No image code here: `calculate` stays the only producer. `heldFamilies` and its rows are not touched, because other open PRs
add rows there.

### Not covered

The value resources (numbers, Booleans, strings, dynamic values) are selected by `planNativeStringValuePhysical` from the
program's demands, not from the realm's description. Issue 8635 has to say what an image holds of them.

### Acceptance

- Output byte-identical.
- No reservation reads the list of uses, and none derives the same answer twice. No size grant.

## Result

2026-12-23, compared with main 1d40c418b2. The module bytes are the same in every case, also for programs that end in a throw:

| Sample | Files |
|---|---|
| every 75th file of `language`, `annexB` and `built-ins` without Temporal, before a last change of one helper | 430 |
| every 30th file of the directories that depend on the replaced searches (`arguments`, RegExp, Map, Set, Promise, Math, JSON, `defineProperty`, Function) | 119 |
| the Temporal library with one of its tests | 1 |

Test: `tests/issue-3518-native-realm-requirements.test.ts`.

`tests/issue-7692-computed-key-absent.test.ts` had a case that failed on main: "a read past a left-out member" spelled `"map"`
as a constant. Main holds the method then and answers as node does, so nothing aborts. The case builds its key at run time now,
as the others there do, and the abort it is about is still there.
