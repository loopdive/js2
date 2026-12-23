---
id: 8551
title: "Prepared path: a computed read of the global object answers the realm's built-in"
status: done
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-22
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: global-object
goal: ir-full-coverage
sprint: current
related: [7609, 8004, 8045, 8143, 8414, 8547]
assignee: "ttraenkler/gdyn"
# 2026-12-22 (#8551): +3 lines: the second selector of the global object and its name, at the end of the one list that
# numbers the realm's values. A selector can be appended nowhere else.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8551 — `globalThis[name]` on the Prepared path

## Problem

Deno's and Node's `primordials.js` read every built-in by a computed name:

```js
["Map", "Array" /* … */].forEach((name) => {
  const original = globalThis[name];
  copyPropsRenamed(original, primordials, name);
});
```

On the Prepared path the realm's global object stores only `NaN`, `Infinity`, `undefined`, `Function` and `JSON` (the
last two where the realm holds them), so the read of any other name aborted (`unmodelled:%GlobalObject%`), a name that
is no global included. In an ES module no miss was proven at all. `globalThis[k] === undefined` was an abort body:
"unproven indexed read cannot be compared with undefined".

## Implementation Plan

### Measurements

Standalone, `wholeProgram: prepared-program-required`, ES module entry, 2026-12-22. Base `fa8a250c62`, head: this
change. One run each on a shared machine at load 9, so the times are coarse.

What the families cost a program that reads one element of an array of them as a value (`[Map].forEach(…)`, base):

| Held | Module |
| --- | --- |
| an array of numbers | 58.1 kB |
| `Error`, `Function`, `Date`, `Math` | 58.7 – 65.1 kB |
| `Proxy`, `Map`, `Reflect`, `BigInt`, `RegExp`, `Symbol` | 66.8 – 70.6 kB |
| `ArrayBuffer`, `Intl`, the wrappers, `JSON`, `Object` | 73.2 – 75.9 kB |
| `Promise`, `Int8Array` | 95.3 – 99.1 kB |
| **all of them** | **293.5 kB** |

What the read costs:

| Program | Base (aborts) | Head |
| --- | --- | --- |
| one read by a concatenated key, no closure | 28.1 kB, 0.4 s | 180.7 kB, 1.4 s |
| `["Map","Array","Object"].forEach((name) => … globalThis[name] …)` | 62.0 kB, 0.9 s | 292.4 kB, 4.5 s |
| the primordials' own three name loops, storing each value and reading `original.prototype` | 86.9 kB, 1.6 s | 535.2 kB, 8.7 s |

A program that ran before pays the same, wherever the read stands, dead code included (review run, 2026-12-22, main
`7220feebbe` against this change, loaded machine):

| Program that runs on both | Main | Head |
| --- | --- | --- |
| Script: `var x`, `delete globalThis[k]`, a read | 70.6 kB | 312.5 kB |
| Script reading an implicit global by name | 56.0 kB | 299.3 kB |
| a read that never executes, beside a sort | 70.0 kB, 1.7 s | 500.6 kB, 11.6 s |

So the realm must hold every constructor family: a value of the read can be any of them, and the legalization writes
each operation's arms by the families the program holds. The cost equals that of naming each built-in as a value
(293.5 kB against 292.4 kB). A program that names most of them anyway, as `primordials.js` does, pays only the rest.

Holding only the names the source spells as string literals would be sound (any other name could abort) and smaller. It
is not done: a composed name (`"Ma" + "p"`) would abort though the realm models it, and `primordials.js` spells all.

### Target structure

- **Detection**: `src/shared/intrinsic-prototype-writes.ts`, in its one walk: a `globalThis` read by a key the source
  does not spell (`sourceComputedGlobalReads`). Every built-in escapes there, for the prototype questions of that module
  and for `builtin-global-binding.ts`.
- **What the program holds**: `source-plain-objects.ts` takes the fact as `lane.globalNames` and treats each global name
  as read as a value (`reserveGlobalNames`), so the legalization needs no arm of its own.
- **The one fact handed to the realm**: a second selector of the global object (`GLOBAL_NAMES_SELECTOR`), as `Math` and
  `Object` have. `native-realm-requirements.ts` derives from it, never from the source: the families
  (`HELD_GLOBALS`), the stored properties (`GLOBAL_NAME_PROPERTIES`) and the proven misses.
- **Misses**: `GlobalObjectEnumeration` (#8045) gets `unmodelled`, the names of a later edition or a host. They join its
  `hidden` names in the existing miss proof (`partialShape`), so that proof has no new case.
- **Writes**: the front end reads a bare `Map` as the realm's without asking the global object. `beforeEffectiveWrite`,
  the one step before every define, [[Set]] and delete, aborts where one would replace a held name.
- **Comparison with `undefined`**: `readsGlobalCarrier` in `identifier-read.ts` says the global object is the carrier.

### Acceptance

- Correctness: each name the realm models answers by identity; a global it lacks aborts; `undefined` only for a name
  that is none; no write makes the bare name and the property differ; a Script that declares a global's name, or whose
  declarations are not all known, keeps aborting.
- Quality: no arm in the legalization, no second list of names, no new case in the miss proof; `whereObjectIs` is
  shared with the abort that spelled the same test.
- Programs without such a read keep identical bytes.

## Result

- 805 programs of `scripts/prepared-byte-identity.mts`: no difference between base and head.
- test262 (checked out at `main`, 2026-12-22): no file reads a string-named global this way; its 24 non-literal
  `globalThis[…]` uses are `Symbol.unscopables` writes and one ShadowRealm file. No test262 run was made.
- The 13 neighbouring test files (global object, script `var`s, unbound globals) give the base's verdicts; nine tests in
  six of them fail on the base too.

### A wrong answer fixed on the way

In an ES module a top-level `var x` was a property of the global object once the object escaped
(`const g = globalThis; g.x` answered `1`; node: `undefined`). `scriptVarProperties` now runs only for the script goal.
Such a read aborts, or, beside a computed read of `globalThis`, misses.

### Refactor (2026-12-23)

`programObjects` mixed one walk, 40 flags, sets and surveys and the rules derived from them. Each concern now has a survey
of its own in `src/ir/objects/`, in the shape `methodValueSurvey` already had: `note` in the one walk, `reserve` after it.

| Module | Holds |
| --- | --- |
| `source-iteration-survey.ts` | what the source iterates, and the iterator families |
| `source-realm-object-survey.ts` | reads of `Math`, `JSON`, `Reflect`, …, and what their members need |
| `source-method-name-survey.ts` | the method names the source spells, and which it may read as values |
| `source-regexp-survey.ts` | matches by a RegExp, and the families of their answers |
| `source-held-wrappers.ts` | the primitive wrappers held |

- `programObjects`: 279 → 204 lines; `source-plain-objects.ts`: 699 → 400 lines (main `f0aaa67440` against this change).
  With their imports, headers and comments the six files together hold 788 lines.
- Main's later changes to the unsplit function are in the survey each belongs to: `stack` (#8686) in the method names,
  `Object.getOwnPropertyDescriptors` (#8651) in the method names and the realm objects.
- Folded: the two walks over "iterates" and "the iterated operand"; three copies of "names this member of a realm object,
  or reads it as a value" (`mayReadMember`); a TypedArray case of `reserveArrayWrappers` its Array case covers; the name
  checks of `validGlobalKeys` and `validGlobalEnumeration` (`distinctNames`); the realm rows looked up again by id.
- Proof: 805 of 805 rows of `scripts/prepared-byte-identity.mts` equal to main `f0aaa67440`, and, before main's later
  changes, 53 programs written for the moved flags, each with three preludes.
- One output changes, found in review: a program that iterates a string and names `next` now holds `next` of the String
  iterator as a value, because the iteration survey reserves its families before the method names are read. So
  `var n = "ab"[Symbol.iterator]().next; n.call(it)` answers as in Node, where it aborted by name; other programs that spell
  `next` beside a string iteration grow by 0.4 to 1.2 kB. `iteration.reserve` must stay before `methods.reserve`.

### Still open

- A program that writes a host's or a later edition's name through the global object (`this.setTimeout = f`) aborts at
  the write beside a computed read.
- Abort by name: `Float16Array`, `Iterator`, `Temporal`, the function globals (`parseInt`, `isNaN`, `decodeURI`,
  `eval`, …), the hosts' names (`setTimeout`, `process`, …), and `console` unless the source names a member it models.
- Other host names (`URL`, `Buffer`, `fetch`) miss, as `typeof URL` answers "undefined": a standalone realm has none.
- `globalThis.Map` and `globalThis["Map"]` in a program without a computed read, `this[name]`, and an alias
  (`g[name]`) in one still abort.
- `globalThis?.[name]` aborts, as every optional computed read does.
- `new C()` of some built-ins reached through a value (`Map`, `Date`, `Array`, `SharedArrayBuffer`), and `JSON.stringify` called through
  one: the same abort as for `[Map][0]`.
- A program without module-init code that reads a built-in as a value is refused ("physical setup cannot be
  materialized"), on the base too: only module-init installs the realm's built-in caller.
- A read that is also a write (`globalThis[k] += 2`) is not detected as a computed read, so it aborts unless the program
  has another one.
- Beside a computed read these still abort: `name in globalThis`, `Object.keys` and `Object.getOwnPropertyNames` of the
  global object, `const {[k]: v} = globalThis`, and a Script's own functions and loop or destructured `var`s by name.
- A built-in reached this way has the gaps it has through any alias (`const C = Symbol`), on main too: a replaced
  `Symbol.prototype.toString`, `valueOf` or `description` and a new member of it are not seen by a later member access on
  a Symbol, and a replaced `Array.prototype[Symbol.iterator]` is not seen by array destructuring. Such a program aborted
  before and answers wrongly now. Main answers it wrongly when the source reaches the built-in by an alias.

## Review

A fresh-context review (2026-12-22, about 200 programs against main `7220feebbe` and node) found no program that is right
on main and wrong, refused or aborting here. Its findings are the additions to "Measurements" and "Still open".
