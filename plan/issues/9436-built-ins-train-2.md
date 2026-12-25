---
id: 9436
title: "Land the open pull requests on the global object and prototypes in one merge-queue entry"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: process
area: ci
goal: dev-velocity
related: [8801, 8868, 9419]
func-budget-allow:
  # 2026-12-25: each pull request adds one or two facts to the survey; the growth is the sum of the contained ones.
  - src/ir/objects/source-plain-objects.ts::programObjects
---

# #9436: land the open pull requests on the global object and prototypes in one merge-queue entry

## Problem

The rest of the open pull requests on built-ins (#9419 is the first part) conflict with main and with each other: three
of them give `Object.prototype.__proto__` an implementation, and main got a fourth one meanwhile (#9372).

## Implementation Plan

- Merge the heads of the pull requests, unchanged, into one branch on top of #9419 and resolve each conflict in its merge
  commit. Where two solve the same problem, one solution stays.
- Acceptance: typecheck, the ratchets and every root test file the branch changes pass on the final state, and a sample
  of test262 files of the touched area loses nothing against main on the IR path.

## Result

Contains #9168 (with #9080 and #9111), #9199, #8988, #9041, #9134, #9058 and #9152 (with #8944, #8952 and #9159). Where
two sides had solved the same problem:

- **`__proto__` of `Object.prototype`**: the realm holds the accessor's functions (#9155). The stand-in of #9372, which
  ran the accessor's steps at each member access and aborted where a program redefines the property, is gone, and so is
  the third implementation of #8903. The three programs of `tests/issue-9372-proto-accessor.test.ts` that had to abort
  now agree with Node.
- **`localeCompare`**: the order of the Unicode root collation (#9097) stays; the order by code units of #8903 is gone.
- **The texts of a Date**: main's library function (#9406) stays; the second one of #8903 is gone. Its `toJSON` and
  `Date.prototype[Symbol.toPrimitive]` are kept.
- **The setters of `Iterator.prototype`** (#9249) have a module of their own (`dynamic-iterator-setters.ts`), as main
  dropped the module they stood in. A program holds them only where it names `Iterator`, or holds an iterator and stores
  under `constructor` or `Symbol.toStringTag`: held by every program with an iterator, they and the built-in caller they
  need took such a program from 19.9 KB to 47.6 KB. Elsewhere a store that reaches them by a computed key aborts, as on main.
- **Accessors that run in the program** (`program-accessors.ts`): one table for Error's `stack`, `__proto__`, the legacy
  statics of RegExp (#9215) and the setters of `Iterator.prototype`.
- **Names on the global object** (`builtin-global-binding.ts`): a name that a script declares is the declaration's
  (#8897), except a `let`, `const` or `class`, which makes no property (#9214); a replaced built-in stays live (#9307).
- **Calls without a receiver** (`receiverless-calls.ts`): the surveys of called, thrown (#9229) and passed (#9214) names
  share one walk.
- **`new` of a value** (`new-target-survey.ts`): one survey answers the questions of #9040, #9280, #9097 and #9202.
- **For-in** (`src/ir/dynamic/for-in-plan.ts`): split out of `source-dynamic-contracts.ts`.
- **Rows that expected a stop** now agree with Node: a write of `globalThis` (#9254, `tests/issue-7608-globalthis.test.ts`)
  and the `constructor` of an Object.prototype method (`tests/issue-7354-m-prototype-premise.test.ts`).
  `tests/issue-7486-kind-abort-sites.test.ts` names stops that still exist. Rows of
  `tests/issue-7350-b3b0-wrapper-catalog.test.ts` and `tests/issue-7586-inherited-global.test.ts` were red on main already
  (`Number.parseInt` and the names of the global object have landed since) and are up to date.
- **`P = class extends P {}`**: the flow analysis (#8869) followed a class into its own parent without end. It stops now;
  found by `tests/issue-9182-class-name-binding.test.ts`, which main does not have yet.
- **`%ThrowTypeError%`** is one function for `callee` and `Function.prototype.caller`, as §10.2.4.1 says; V8 has two, so
  that row of `tests/issue-9214-lost-builtins.test.ts` holds the answer itself.

Set on `claude/train-second` (#9489), which brings auto-accessors (#9341), classes that extend `Function`
(#9317) and names a sibling module's eval sees (#9243). Its realms of
their own (#8781) read names off another realm's global object: `namesOfOtherRealms` finds those beside the scan of
#8897. Rows that expected the refusal of such a program, or of one that
writes a class's binding in another module (#9182), check its answer or a form that is still refused
(`tests/issue-7446-*`, `7840`, `8167`, `8336`, `8356`, `8441`, `8825`, `9090`).

## Known gaps

- After `var before = globalThis; globalThis = 1;`, which main refuses to compile, `typeof before.globalThis` throws in a
  program without `console.log`; `String(before.globalThis)` is right.
- A built-in name of the global object that the program makes enumerable (`globalThis`) is listed by `for (k in this)`
  after the declared names; Node lists it before them. Main stopped such a program.
- A function that only has the name `__proto__` brings the accessor of `Object.prototype` (2 KB), as the names `toString`
  and `valueOf` bring theirs.
