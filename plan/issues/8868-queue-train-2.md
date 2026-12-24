---
id: 8868
title: "Land the reviewed Prepared-path pull requests that conflict with each other in one merge-queue entry"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: process
area: ci
goal: dev-velocity
related: [8801, 8431, 8593, 8692, 8720, 8805]
---

# #8868: land the reviewed Prepared-path pull requests that conflict with each other in one merge-queue entry

## Problem

After the first train (#8801) 21 reviewed pull requests were left that stack on, or conflict with, each other: buffers,
`using`, async generators, RegExp species, copied built-ins. One at a time, each landing sends the rest back for a merge.

## Implementation Plan

- Merge the heads of the pull requests, unchanged, into one branch, and resolve each conflict in its merge commit. A body
  that one side moved to the backend-neutral opcodes keeps them, and the other side's change is carried over.
- Have the resolutions (`git show --remerge-diff`) reviewed with fresh context: the pull requests were reviewed alone,
  the seams between them were not.
- Acceptance: typecheck, lint, the ratchets and every root test file the branch changes pass on the final state.

## Result

What the merges themselves changed, beyond a plain union of both sides:

- **Atomics after a shrink** (#8540 with #8692). A conversion of an argument may shrink the buffer below the element. An
  access now checks its index again (`revalidate`, `src/ir/program/dynamic-atomics.ts`): the specification's RangeError,
  where V8 throws a TypeError.
- **newTarget with a buffer of varying length** (#8593 with #8692). The length is compared with the maximum before
  newTarget's `prototype` is read, and a DataView's length is checked again after it (`dynamic-buffer.ts`).
- **`Object.keys = f`** in every spelling of the member makes the realm hold `Object` (`needsConstructorObject`,
  `src/ir/objects/source-plain-objects.ts`).
- **A copied `replaceAll`** (#8465 with #8805) takes a function, as a copied `replace` does (`takesReplacement`).
- **`Object.entries` and `Object.values` of a Proxy** (#8507 with #8676 of main) answer by its traps, as a spread does: one walk
  (`copyOwnEnumerable`), one key list (`ownPropertyKeys`).
- **Duplicates folded.** One refusal of `await using` instead of two; a spread argument without top-level code is the
  abort of the legalization (#8720) and no longer a refusal of the whole program besides (#8337), so the spread helpers
  take the builder alone; `valueCallsReachBuiltins` replaces `runsTopLevelCode`; `dynamic-builtin-super.ts` is gone in
  favour of `dynamic-builtin-construction.ts`.

- **What lowers to the dynamic value** (#8378, #8532 with #8856 of main): main asks the whole program, so the train's own
  question for programs with BigInts is gone; `resultCarries` answers a call of the program's code, `callsDispatcher`
  any other (`source-dynamic-provenance.ts`).
- **A species that is a proxy** (#8431 with #8684 of main) is constructed through its traps, and one of no constructor is
  a TypeError again (`regexp-species.ts`, `constructThroughProxies`); the text merge had left the run-time abort.
- **One question whether a program shares a converting function** (`sharesConverting`, #8585) for operators too, and one
  `numbersOrShared` for `+`, the numeric operators and `==` (#8474, #8378, #8835 of main).
- **What the checker proves of a member name** (#8361 of main with #8600) is one function, `memberOwnersOf`
  (`source-member-owners.ts`); the facts of `programObjects` that hold are written by `whereTrue`.
- **Rows that expected an abort or a refusal** of what the train now runs compare with node instead (#7354, #7580, #7603,
  #7725, #8327); two name the refusal that is left (#8054, #8822).

Tests: `tests/issue-8692-prepared-resizable-array-buffer.test.ts`, `tests/issue-8805-renamed-builtin-copies.test.ts`,
`tests/issue-7350-slice1-expando-escape.test.ts`, `tests/issue-8720-prepared-uncalled-builtin-values.test.ts`.
