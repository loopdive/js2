---
id: 8376
title: "Object.prototype.toString reads @@toStringTag with the ordinary [[Get]]"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [7561, 7934, 8038, 8039, 8121, 8358]
assignee: "ttraenkler/session-e"
---

# `Object.prototype.toString` of an object with a tag of the program's own

```js
var o = {};
Object.defineProperty(o, Symbol.toStringTag, { value: "T" });
Object.prototype.toString.call(o); // "[object T]"
```

The Prepared path ended at the run-time abort "an object's @@toStringTag, which the realm does not honour". The
Temporal library runs into it.

The tag was a table of identity tests (is it `JSON`, does it inherit from `Map.prototype`, …) with the abort wherever
another object had the property. Four answers were wrong without an abort: a function with an own tag, a redefined or
deleted tag of `JSON`, `Math` or `Reflect`, and a tag set on `Function.prototype` or `Symbol.prototype`.

## Implementation Plan

### Target structure

- `src/ir/program/dynamic-object-tag.ts`: where the realm holds `Symbol`, one read decides (§20.1.3.6 steps 15-17):
  Get(ToObject(value), @@toStringTag) through the realm's `js.object.get`, a String is the tag, any other value leaves
  the builtinTag (`readTag`, `tagOr`). This replaces the abort, the generator arm and the identity table for these programs.
  A program that cannot name the key keeps the table (`initialTag`), without a property read.
- The read finds what the realm holds, so the realm's catalog has to hold it. A comparison of the catalog with node's
  own properties shows one object without the property: `console`. It gets it, through the existing `toStringTag` row.
- `Date.prototype` and `RegExp.prototype`, partly modelled, abort for a key their rows do not list. Neither has an own
  @@toStringTag, so the read goes on along the chain (`ABSENT_SYMBOLS`); for a constructor #8350 does the same.
- A proxy answers through its own arm (`ProxyArms.tag`, `dynamic-proxy-tag.ts`): IsArray and IsCallable of the ultimate
  target, then its [[Get]].
- The spelled-out call `Object.prototype.toString.call(v)` boxes an operand of any static type (`src/ir/from-ast.ts`).

### Acceptance criteria

- Own, inherited, accessor and non-String tags, primitives, functions, built-in objects and proxies agree with node.
- No answer that was right becomes an abort.
- JS-environment output is byte-identical.
- Quality: one read instead of a test per built-in; no new import cycle.

## Result

Measured on 2026-12-22 against main 6e0105ee74 (which has #8350), comparing the compiled program's answer with node's: of
110 small programs 90 agree (28 before) and none got worse; five of them gave a wrong answer before without an abort. The
pull request has the test262 run before and after and the comparison of the JS-environment output.

Not part of this:

- `Proxy.revocable`'s function cannot be called on this path (3 of the `toString/proxy-*` files).
- The tag of a proxy in a program that does not name `Symbol` stays the run-time abort: a `get` trap would receive the key,
  and the realm holds no `Symbol` (`toString/proxy-array.js`).
- The tag of the global object is the host's and stays an abort.
- `%IteratorPrototype%`'s tag is a getter this path cannot call yet; an object that reaches it stays an abort (PR 8416).
- An async function's own tag needs `%AsyncFunction.prototype%`, which the realm does not hold.
