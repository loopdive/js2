---
id: 8880
title: "Prepared path: objects convert to primitives in a program whose `Symbol` is a binding of its own (lodash)"
status: done
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: symbol
goal: ir-full-coverage
sprint: current
related: [7934, 8037, 8585, 8679, 8762, 8848]
assignee: "ttraenkler/lodash"
---

# #8880 — conversions beside a `Symbol` of the program's own

## Problem

```js
var Symbol = 3;
var out = "" + {} + Symbol; // refused: ToPrimitive of an object in a program that names 'Symbol'
```

Every conversion of an object, `instanceof`, `Object.prototype.toString.call(o)` and `JSON.stringify(v)` was refused or
aborted in such a program, also where the binding is a parameter of one function. lodash, lodash.camelcase,
lodash.isequal and lodash.merge start with `var Symbol = root.Symbol` and stopped here (main b3ef410c5f, 2026-12-23).

This is not #8848 (an object with a tag, in a program that holds the realm's `Symbol`), which is on main.

## Implementation Plan

### Cause

`namesUnheldSymbol` (`src/ir/program/dynamic-value-kinds.ts`): the source spells `Symbol`, but the realm holds none,
because the name is not the unchanged global. The refusals date from before the realm had Symbols (#7354 O2b): the name
was then the only sign that an object might carry `@@toPrimitive`. Since #7934 the realm holds the family wherever the
program can obtain a Symbol. The body of ToPrimitive already asks that (`admitted.includes("symbol")`).

A program without the family has no Symbol value. Each other way to the realm's `Symbol` stops by itself:

| Way | What happens |
|---|---|
| `globalThis.Symbol`, `this.Symbol`, a sloppy function's `this`, `Function("return this")()` | run-time abort, `unmodelled:%GlobalObject%` |
| `globalThis[k]`, its descriptor | the realm holds the family since PR 8599, and the conversions ask it |
| the bare name in another scope or module, in `with`, in `eval` or `Function` code, after `Symbol = …` | `identifier "Symbol" is not in scope`, or no provider for the code |
| a Script's `var Symbol = Symbol \|\| …` | refused by the binding rule of script variables |
| `Reflect.ownKeys`, `Object.getOwnPropertyDescriptors`, a Proxy | the realm holds the family |

### Change

- One question for the refusal and the lowering: does the realm hold `Symbol`. The refusals in `toPrimitive`
  (`dynamic-value-chains.ts`), `objectTagOf`, `dynamicInstanceOf` and `dynamicJsonStringify` go, and with them the
  special cases that kept a refusal in the converting function (`sharesConverting`, `shareNumber`).
- No new code. 25 source lines fewer.

### Acceptance criteria

- Conversions agree with node: hints, order of the reads, inherited, replaced, deleted and uncallable methods, getters,
  Date, functions, errors, `instanceof`, the tag, `JSON.stringify`.
- A program that reaches the realm's `Symbol` stops, and never answers as if objects had no `@@toPrimitive`.
- Programs that do not name `Symbol` keep their bytes. No conflict with PR 8771 that main does not have.
- Quality: refusals are removed, not refined; no second predicate.

## Result

- `tests/issue-8880-own-symbol-binding-conversions.test.ts`. Three tests that expected the refusal (#8474, #8575, #8585)
  now compare with node.
- About 80 probe programs against node, as Scripts and as modules: no wrong answer.
- `scripts/prepared-byte-identity.mts`, 805 programs, against main a6fa855dcc: all identical.
- `JSON.stringify` with a space or a key list beside a `Symbol` of the program's own, for example
  `(function (Symbol) { Symbol; })(1); JSON.stringify({ a: 1 }, null, 2)`, was refused by the compiler and now stops at
  run time by name. Neither gives a wrong answer.
- The four packages get past this refusal and stop at the next one (below).

## Left for later

`namesUnheldSymbol` still has four users: `heldBuiltinRungs` (`dynamic-prototype-methods.ts`), `programObjects`
(`source-plain-objects.ts`), `bigintOf` and the shared `+`. The first two files take no new PR for now, and PR 8771
changes the lines of the other two. They abort or share less than they could, with no wrong answer: in a program with a
`Symbol` of its own, a call of a held built-in that converts objects (`var c = [].concat; c.call(…)`) and `BigInt(object)`.
Once PR 8771 is on main, delete the predicate and its uses.

What stops the lodash packages next, found with each step simulated in the package's source, on PR 8771 with this change:

1. `Function("return this")()` in a file that is not the entry. #7487 builds literal `Function` code for the entry only.
2. `root.Symbol`, and `root.Map` and others by a computed key: the global object does not hold them (#8551, #8679; the
   plain member read is in neither).
3. lodash.camelcase answers its three cases if `root.Symbol` is `undefined`. With the realm's `Symbol` it stops at
   "String.prototype.match in a program that may override Symbol.match".
4. lodash itself: `Array(…)`, called through a local `Array = context.Array`.

On main without PR 8771, "RegExp construction with a possible Symbol.match override" comes before these.
