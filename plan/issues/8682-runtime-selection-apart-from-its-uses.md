---
id: 8682
title: "What a program selects from the native runtime is one record, apart from where it uses it"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: m
feasibility: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
parent: 8374
related: [8374, 8635, 8670, 8606]
import-cycles-allow:
  - backend->ir: 123 # 2026-12-23 (#8682): native-string-values.ts is split, both files read the program's demands
---

# What a program selects from the native runtime is one record

Fifth preparation of the precompiled library (work e in issue 8635). Issue 8670 did this for the realm. An image and its
consumer have to select the same: everything. That needs one place where a selection can be stated instead of derived.

## Read on 2026-12-23, head ca5eb4a980 (issue 8670)

| Selected | Derived today in | Form |
|---|---|---|
| Dispatcher arities, vector and publish arities, receiver, argument count, construct records, callables of the caller | `calculate` of `native-invocation-requirements.ts` | already fields next to `uses`; reservations read only the fields |
| Arms of the dispatchers | `resolveEntries` of `native-source-closure-callables.ts`, from the called closures in `uses` and `getterUses` | derived when bodies are filled |
| Calls of accessors | the same function, a loop over the program | already a field |
| Value resources on or off (`numeric`), dynamic values, Booleans, string equality, generator frames, `TypeError` text of a call | `planNativeStringValuePhysical`, in between the checks of each literal | local variables, mixed with refusals and the uses of literals |
| RegExp carrier | the same function | local variable |
| Concatenation, batches and length of strings | `deriveNativeStringOutputRequirements` | a record of its own |

So the reservations of the invocation side need nothing here. Two things there still depend on uses and belong to issue 8635:
the arms, which are its "record of arms", and that a program without any use has no invocation resources at all. The reviver
call of `JSON.parse` is the dispatcher of arity 3. Where extensible object layouts are decided was not traced.

## Implementation Plan

### Target structure

- A new module `native-value-selection.ts` next to `native-string-values.ts`, which has 917 lines, with one function
  `selectNativeValueResources(demands, booleans, invokes, realm)`. It returns the record `NativeValueSelection`: `numbers`, `booleans`, `dynamicValues`, `equality`, `calls`, `generatorFrames` and `regexpPrograms`.
  It answers from the demands and reports no position. Booleans come from `selectNativeBooleans`, which also depends on the
  policy of the target and on getters, and are passed on. The rows of `regexpPrograms` are data of the program; only whether
  the carrier exists is a selection.
- `planNativeStringValuePhysical` keeps what belongs to positions: refusals, literals and their uses. It reads the record and
  asks no question about the program that the record answers.
- What `selectNativeBooleans` refuses stays a refusal with its position.

Removed: the two searches for a call of a closure and for `string.eq` inside the planner, and the condition of `numeric` over
five lines there.

### How an image uses it, in issue 8635

The image and its consumer state a complete selection, taken from the closed types: every field of this record, of the
invocation requirements and of the realm's description. For the two cases that review and session lead asked about:

- **Mapped `arguments`** (`descriptorDependencies.mappedArguments`) follows from `js.object.bind-argument` among the features.
  An image holds every feature, so it is true.
- **Calls of accessors** (`realmAccessors`) is stated as true, with the dispatchers of arity 0 and 1.

Nothing of this lands here: a complete selection without an image would be an export without a user.

**User of the record today:** `planNativeStringValuePhysical`, so every program with native values. It does not wait for the
image.

### Order

On the branch of PR 8627. PR 8595 changes how the RegExp literals are declared in the same function: whoever lands second
merges.

### Acceptance

- Byte-identical: the samples of issue 8670, and the Temporal library with one of its tests.
- A test of the record: two programs that differ only in how often they use a resource have the same selection, and
  what the invocation, the Booleans or the realm need is selected without a use in the program.
- `planNativeStringValuePhysical` gets shorter. No size grant, no new export without a user.
- Review by a fresh agent before `hold` is released.

## Result

2026-12-23, compared with PR 8627 at ca5eb4a980, Prepared path, standalone. The bytes and the verdicts are the same in every
case: 430 files (every 75th of `language`, `annexB` and `built-ins` without Temporal) before the review, 78 files (every 45th
of nine directories) and the Temporal library with one of its tests on the final code.

Review by a fresh agent, 212 pairs of own programs: no difference in output. Its findings, all repaired: this file claimed
that the invocation side is complete, the record had no Booleans, and most wrong changes of the selection passed the tests.

Tests: `tests/issue-3518-native-string-value-planning.test.ts`. Each of ten single changes of the selection, such as a
forgotten projection filter, fails it.
