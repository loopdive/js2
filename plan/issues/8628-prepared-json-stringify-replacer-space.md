---
id: 8628
title: "IR path: JSON.stringify with a replacer (function or list) and a space"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-f
depends_on: [8602]
related: [8363, 8142, 8064]
---

# JSON.stringify with a replacer and a space

## Problem

On the Prepared whole-program path `JSON.stringify(value, replacer, space)` ends at the named run-time abort
"JSON.stringify with a replacer or space" for every replacer and space other than `undefined` and `null`. Issue 8363 left
both out. So `JSON.stringify(x, null, 2)`, the usual call in programs, does not run.

## Implementation Plan

Three modules in `src/ir/program/`: `dynamic-json-stringify.ts` (the serializer of issue 8363), `dynamic-json-format.ts`
(the call: it reads the two options) and `dynamic-json-text.ts` (the text of a container: brackets, commas, line breaks).

**The options** (§25.5.2 steps 4 to 8), read once by the call, in the specification's order:

- The replacer. Callable (`b.callable`, a proxy too): ReplacerFunction. Else where IsArray (`isArrayValue`, a proxy too):
  PropertyList, a realm array of the names, each once: an element that is a String, a Number, or an object that wraps one,
  by ToString. Anything else is ignored.
- The space. A Number or String object is converted (`unwrapped`, the step Str already has). A Number gives
  min(10, ToIntegerOrInfinity) spaces, a String its first 10 units, all else the empty string.

**The serializer.** One algorithm, written as two shared functions: `__json_serialize(value, key, stack)` as before, and
`__json_format` with the format behind it: `holder`, `replacer`, `names`, `gap` and `indent`. `undefined` stands for an
absent replacer or list; an empty gap for none.

- Str: after `toJSON` the replacer is called with the holder as `this` and `(key, value)`. The root's holder is a new object
  with the value under `""`; `__json_serialize` has none, as only a replacer sees it.
- JO takes its keys from the property list where there is one, else from the object as today.
- JA and JO write `indent` + gap before each member and `indent` before the closing bracket, and `": "` for `":"`.

A program that only calls `JSON.stringify(v)`, as the harness does in every test, must not pay for the format. That call is
its own operation (`dyn.json_stringify`) and asks for `__json_serialize` alone. A call through a function value always
passes three arguments, so it takes the format whatever the source wrote.

**Reuse.** `isArrayValue`, `lengthOfArrayLike`, `getIndex`, `createDataElement`, `callbackCall`, `unwrapped`,
`js.object.string-substring`. No new realm contract and no new native body.

**Left out.** A value that is a proxy (its [[OwnPropertyKeys]] on this path), BigInt's `toJSON`, Date's `toJSON`.

### Acceptance criteria

- The files `built-ins/JSON/stringify/replacer-*` and `space-*` pass, but for those another cause blocks (named here).
- No test262 file is lost among those that mention `stringify`.
- Order of reads, calls and conversions agrees with node.
- One module per concern, no function over the budget, no second unwrapping or IsArray.
- A program with only `JSON.stringify(v)` keeps its bytes.

## Result (2026-12-22, base 3ab68d34, standalone, `TEST262_COMPILER_PATH=ir`)

87 test262 files that mention `stringify` ran (159 do; the runner leaves out the `intl402` and `staging` ones):
16 passed before, 43 after, none lost. All 27 are `replacer-*` and `space-*` files. Three of that group still fail:

| File | Reason |
| --- | --- |
| `replacer-array-wrong-type.js` | the value is a proxy |
| `replacer-array-proxy-revoked.js` | `Proxy.revocable` |
| `replacer-array-proxy-revoked-realm.js` | a second realm |

| Program | Bytes before | After |
| --- | --: | --: |
| `JSON.stringify(o)` | 55,808 | 55,808 |
| `var s = JSON.stringify; s({ a: 1 })` | 58,041 | 59,606 |
| `JSON.stringify(o); JSON.stringify(o, null, 2)` | 56,433 | 58,953 |

**Not from this change:** a space between 0 and 1 gives no gap (§25.5.2 step 6), while V8 writes line breaks; the test leaves
it out. `JSON.stringify(v)` of an operand the checker can type is still refused by from-ast (about 15 `value-*` files);
that is issue 8632.

**Review.** A reviewer without the author's conclusion compared about 80 programs with node and found no wrong answer. Fixed: a
proxy as the space or in a list was an abort and is now ignored; a comment that denied the cost of a call through a value;
this plan, which named other modules; three copies of small helpers; a parameter that one of the two functions did not use.

**Second review (Session O, 2026-12-22, 84 programs against node).** One defect, fixed: a name of a replacer's list that only
a member the realm does not hold would answer (`__proto__` of a plain object, an error's `stack`) was left out silently. The
read of a listed name now ends at the abort of `o[k]` with that key. A name the realm knows to be absent is left out as
before; `toString` or `constructor` in a list aborts too, though node leaves these functions out. The check brings the
realm's table of such names: `JSON.stringify(o, null, 2)` grows from 57,703 to 60,522 bytes, `JSON.stringify(o)` keeps its
55,818. `JSON.stringify(e, Object.getOwnPropertyNames(e))` of an error still has no `stack`: the realm's list of an error's
own names has none, which is no part of this issue.
