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
related: [7609, 8004, 8045, 8143, 8414, 8547, 8718]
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
  (`HELD_GLOBALS`) and the stored properties (`GLOBAL_NAME_PROPERTIES`).
- **Misses** (on #8718's table since 2026-12-23): `GlobalObjectKeys` gets `holdsNames`. The miss proof is main's: a name the
  realm lacks (`window`, `process`, `Temporal`) is `undefined`, as a bare read of it is.
- **A program's own slot** (`globalThis["__app__"]`, `globalThis[Symbol.for("x")]`, also through a module-level `const`) is
  no read of a built-in (`spellsOwnGlobalKey`), so the program holds nothing more than on main.
- **Writes**: the front end reads a bare `Map` as the realm's without asking the global object. `beforeEffectiveWrite`,
  the one step before every define, [[Set]] and delete, asks `globalKeyState` for the key and aborts where the table says
  that the object holds a built-in under it. No name is in a body.
- **When**: every startup source is a module, or the program is one Script whose declarations are all known and name none
  of the realm's globals (`leavesRealmGlobals`). Else the read aborts as before.
- **Comparison with `undefined`**: `readsGlobalCarrier` in `identifier-read.ts` says the global object is the carrier.

### Acceptance

- Correctness: each name the realm models answers by identity; a global it has without a value aborts; any other
  name is `undefined`; no write makes the bare name and the property differ; a Script that declares a global's name, or whose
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

### On #8718's table (2026-12-23)

#8718 made the global object's names data and removed the lists this change had extended. What is here is written again on
its table: one state (`HELD`), one field, one condition before a write. Against the first version:

- The written names are entries of the table, no longer comparisons written out in the bodies of define, set and delete.
- `in` and `Object.hasOwn` answer for a held name.
- The functions the realm holds as values (`encodeURI`, #8572) answer by identity where the program names them as values.
- A Module's `var` is no property of the global object: main does that itself now.

Not here: a split of `programObjects` into survey modules, which an earlier state of this PR had. It is kept under the
local tag `split-survey-248a` for a PR of its own.

### Still open

- A global the realm lacks misses, whether or not the program spells it: `globalThis[k]` with `k = "Float16Array"` is
  `undefined`, as `typeof Float16Array` answers "undefined" there on main. Node 24 has it.
- `globalThis[k]` with `k = "__proto__"` aborts, in the body of the realm's getter; main aborts at the read.
- Abort by name: `Iterator`, the function globals (`parseInt`, `isNaN`, `eval`, …; `decodeURI` and its siblings unless the
  program reads one as a value), and `console` unless the source names a member it models.
- A key only run time knows (`globalThis[i]`, a parameter) costs every built-in, also where it never names one: about 60 kB
  become 450 kB, 1 s of compile time becomes 5 s (2026-12-23, unoptimised).
- `globalThis.Map` and `globalThis["Map"]` in a program without a computed read, `this[name]`, and an alias
  (`g[name]`) in one still abort.
- `new C()` of some built-ins reached through a value (`Map`, `Date`, `Array`, `SharedArrayBuffer`), and `JSON.stringify` called through
  one: the same abort as for `[Map][0]`.
- A program without module-init code that reads a built-in as a value is refused ("physical setup cannot be
  materialized"), on the base too: only module-init installs the realm's built-in caller.
- A read that is also a write (`globalThis[k] += 2`) is not detected as a computed read, so it aborts unless the program
  has another one.
- Beside a computed read these still abort: `Object.keys` and `Object.getOwnPropertyNames` of the
  global object, and a Script's own functions and loop or destructured `var`s by name.
- A built-in reached this way has the gaps it has through any alias (`const C = Symbol`), on main too: a replaced
  `Symbol.prototype.toString`, `valueOf` or `description` and a new member of it are not seen by a later member access on
  a Symbol, and a replaced `Array.prototype[Symbol.iterator]` is not seen by array destructuring. Such a program aborted
  before and answers wrongly now. Main answers it wrongly when the source reaches the built-in by an alias.

## Review

A fresh-context review (2026-12-22, about 200 programs against main `7220feebbe` and node) found no program that is right
on main and wrong, refused or aborting here. Its findings are the additions to "Measurements" and "Still open".

A second one (2026-12-23, about 110 programs, after the move to #8718's table) found programs that main runs and this change
aborted (`globalThis[k]` of `window`, `process` or `Temporal`, read or written), and programs with a slot of their own on
the global object that grew from 66 to 457 kB. Both are fixed: the state for such names is gone, and `spellsOwnGlobalKey`
leaves the slots out. It found no wrong answer.

## Merge of main 4fab5242a3 (2026-12-23)

Main brought resizable buffers (#8692), DataView's BigInt accessors (#8734), index operations (#8552) and
DisposableStack (#8565). The BigInt arrays now use main's list of BigInt element types and its boxing of 64 bits; the
copies here are gone. A computed read answers `DisposableStack` too. All 805 proving programs are byte-identical to
main.
