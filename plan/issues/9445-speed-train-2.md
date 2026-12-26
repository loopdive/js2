---
id: 9445
title: "Land the integer and the array PRs together (searches, remainders, Math methods, instance arrays, objects without a heap)"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [9423]
related: [9110, 9133, 9150, 9165, 9173, 9178, 9205, 9224, 9277, 9305, 9309, 9320, 9373, 9383]
import-cycles-allow:
  - frontend->ir: 52 # 2026-12-25 (#9445): 45 on main with the Python import (#9504), 7 more by the C frontend (#9535), whose own grant counts from before
---

# #9445: speed trains 2 and 3

## Problem

PRs 9055, 9097, 9213, 9214, 9215, 9216, 9225 and 9239 keep integers as integers. They were written before #9313, #9356 and #9381,
which changed the same passes on main and in train 1 (#9423).

PRs 9004, 9063, 9091, 9148, 9155, 9208 and 9248 prove more about objects and arrays. The object flow they extend was changed by
#9302, #9188 and #9410 since.

## Implementation Plan

One merge commit per topmost PR, heads unchanged: 9097 (contains 9055), 9225 (contains 9213 to 9216), 9239, 9208 (contains 9004,
9063 and 9148), 9091 (contains 9155) and 9248, on top of train 1.
Acceptance: the changed tests of every PR pass, the speed guard shows no loss, a test262 sample is unchanged.

## Conflicts and how they were resolved

- **New values of a pass**: the PRs' `FreshValues` is gone. All passes use main's `NewValues` (`new-values.ts`).
- **9097** (`inline-small.ts`): the PR's structure with main's `freeOperations`. `unfoldRecursion` uses the same `inlineBody`.
- **9097** (`CallGraph`): one graph with an optional filter, in place of a second walk over the calls.
- **9225** (`counter-bounds.ts`): relations include `eq` and `ne`. `orderOf` stays for the searches, which need an order.
- **9225** (`program-middleend-ir.ts`): a program with checked proofs (#9356) skips `mathOfIntegers` and `divideIntegers`, as it
  skips the other passes that rely on the ranges.
- **9239** (`runtime/verify.ts`): the PR's table replaces the four functions; it got rows for `i32.rem_s` and `ref.eq`.

## What only the combination showed

- **9097 with #9300**: the value bridge read the units of a string from an `externref`, while the operation takes a native string
  now. Every program with an exported untyped function failed to compile. The bridge converts the value.
- **9097 with 9225**: the slots that `splitTestedValues` adds hid the searches. `plainSlotsToValues` takes the slots back that no
  loop or branch changes, also those of an i64, before `searchInRuns`.
- `issue-9110`: the ranges now prove more about the test program, so its last call uses larger numbers.

## The array and object PRs

- **9208, 9091** (`sealed-callables`, `sealed-calls`, `from-ast`): one function lifts the bodies that a direct call enters, for the
  classes of #9150 and for main's constructors.
- **9248** (`number-vector-elements.ts`): `provenArrays` visits every known source, so that the modules of #9165 take part, and
  the vectors that functions share (#9302) keep their own groups.
- **9248 with #9377**: an array that is no number vector has no group. The index proof asked such an array whether it is shared and
  crashed; it now has no allocation there. The new row of `issue-9377` lengthens one in a function.
- `issue-9377`, "an Array of the program": the method's result became a Wasm array (#9383), which the row did not mean to test. The
  row returns an array of a call instead.
- Moved to keep the files below the size limit: `arrayTypes` to `source-number-vectors.ts`, `knownClosureSignature` to
  `known-closures.ts`, `passedOn` and `destructuredValue` to `value-destinations.ts`,
  where #9436 has put them too.

## Found by the tests and the speed guard on the finished merge

- **9091 (#9165) with the receiver caches, Acorn 1.7 times as slow**: the classes of several modules can be structs now. In Acorn
  those are a few small ones beside its large general `Parser` (470 accesses on structs, 2,858 on general objects), and the bodies
  for direct calls have none of the caches that general objects are read through. `areWorthStructs` makes no structs where general
  objects have over four times as many accesses. All Octane programs have none. The 5 % of memory that #9205 saved for Acorn on linear memory
  need structs, so they are gone too.
- **9225, navier-stokes 1.24 times as slow**: the slots of `splitTestedValues` also hid the loads that repeat.
  `plainSlotsToValues` runs right after the ranges are read, in place of the later run before `searchInRuns`. The other 1.16 times
  came from the merge itself: it let `slotsToValues` take an i64 for the sake of `plainSlotsToValues`, so each step of an index lived to
  the end of a pass. An i64 that sees a merge keeps its slot now: 4.77 ms, 4.79 on the trains in front, 5.57 before.
- **9208 (#9173) with 9091**: the entry of a direct body answers a number where the closure's calls are known. A call of a
  known closure as a statement (`p.set(5);`) went through the dispatcher; it is direct now, and no dispatcher has an arm for a
  known closure.
- **9208 (#9173) with a stored library** (#8635): the library may replace built-ins, whose results the object flow takes for
  numbers. A library and a program on one (`sharesRealm`) keep to the proofs that need no flow.
- **9208 (#9302)**: a function that always throws counted as one whose every result is a number vector.
- **9091 (#9150) with #9410**: a declaration counted as code of a class, so one that makes functions lost its direct calls.
- **9097 with #9164**: `normalize` read units from the carrier of its text, not from the text.
- `issue-9302`, "a filled array": an array that `Array(n).fill(x)` makes and a function hands over is the realm's; the answer is right.
- Three rows were red on main already and are up to date: `issue-8036` (names of the typed entries), `issue-8537` (a `let` behind
  the call to a closure compiles and throws a ReferenceError) and `issue-9025` (this program has no site of a module variable).

## Joined with the trains in front (#9489, #9436, #9424)

The branch stands on `claude/train-second`, `claude/train-builtins-second` and `claude/train-guards`.

- **`ProgramGoal`** (`proven-types.ts`) holds what a build knows of its program: a Script, a shared realm (#8635), guarded keys (#9190).
  With one of the last two there are no proofs from the object flow and no structs. It replaces the second analysis of #9190.
- **`string-char-code-at`** takes a native string since #9110. The bridge calls (`compiler-calls.ts`), `localeCompare` and
  `normalize` convert the carrier; no type error shows a caller that does not.
- **#8373**: the checker asks for the proven types before the libraries among the sources are marked, and the parts of a program
  were remembered from then. So a program's `var Math` was no longer refused beside a library that reads `Math`.
  `markLibrarySource` forgets the parts.
- `issue-8084`: both classes of the program are structs now. A read by a computed key keeps them general objects.
- `issue-7874`, `issue-8218`, `issue-8317`, `issue-3525`: they expected refusals or a signature that the trains in front changed.
- `prepared-in-operator`: `"__proto__" in object` is answered now, as Node does; the row is the one of #9322.
- **#9488, #9469 and #9486** are merged in at their heads. Temporary records (#9239) go through the same two
  helpers as the records of more than 999 fields, and a region forgets its weak caches before its free records.
- **#9478, #9414 and #9476**: `keyPathReaches` of #9478 is in `unmodelled-keys.ts` now. #9414 and #9469 both added the role `cache`; it is
  one role with both rules. #9414 knew arrays only: of a record it empties the references and leaves the numbers.
- **#9504 with #9424**: Python modules are read after `ses` is provided, and both rules for the types of a JavaScript form apply.
- **#9535 with #9373**: the operators of numbers with a width are rows of `NUMBER_OPERATORS` too, made from
  `machine-operators.ts`; `runtime/operator-kinds.ts` said the same a second time and is gone. An operator that both had stands
  in `machine-operators.ts` alone, with its folding in `fold-machine-operators.ts`.
- **#9205 with #9471**: a function object is made at the first read and stays, and with it the memory of the first call from the
  host, once. The memory test starts with a small call.
- **#9472 (typed arrays in module variables) with 9225**: both ways to read a module variable meet in `lowerPassedBuffer`. Its answer
  is compared with `undefined`: the first value of a function has the id 0.
- **#9545 (legacy statics of %RegExp%)**: on main plus #9545 alone, Acorn on linear memory grew with every parse the host called for
  (32 MB, then 96 MB after 14). A realm that holds a static remembers the text of its last match, and Acorn counted as one because
  it makes patterns, has a field `input` and spells the text `constructor`. A name read of `this` alone counts now only where the
  source hands %RegExp% on, and a second selector of %RegExp% tells the realm that the source reads none of the statics.
  `issue-9445-parser-gives-memory-back` holds that. `issue-3518-native-realm-requirements` and `issue-8157` know the new getters.
- **#9165, right behind the train**: `const same = imported` counted as an unknown value, because the initializer of a variable was
  taken for its name. A program that converts `same` to a string trapped: the class kept its fixed fields. Found and fixed by
  the lane of #9622; a row in `issue-9165-sealed-classes-of-modules` holds it.
- **#9190, right behind the train**: `standaloneSourceAnalysis` dropped `guardsKeys`, so a guarded build took types from the
  object flow. 30 programs with guarded keys answered the same with and without it: the flow proves something only for a key
  that is spelled as a constant, and the guard lets those through. The option arrives again; found by the lane of #9652.

## npm packages (2026-12-26)

PR 9155 lets programs of several modules reach the object flow, so npm packages got there for the first time. is-regex,
react and qs then stopped with a stack overflow, and programs with Node's library (picocolors) took minutes. Repairs, with
`tests/issue-9445-analysis-ends.test.ts`:

- What stands for all objects that outside code has can be handed out itself. It no longer refers to itself (`release`).
- A RegExp method that is a setter writes `lastIndex` inside `runs.run`, which knows what is running already.
- The analysis gives up after 200,000 calls, and the program compiles without structs. Counted on 2026-12-26: Octane up to
  5,270, Acorn 30,795, is-regex over 28 million.
