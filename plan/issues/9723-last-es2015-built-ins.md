---
id: 9723
title: "Prepared path: the last nine ES2015 files (normalize, eval behind a proxy, Symbol's @@toPrimitive, a proxy above a primitive)"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [5152, 8903, 8994, 9162, 9164, 9401]
---

# #9723 — The last nine ES2015 files

## Problem

Measured on main `830afd8b6`, 2026-12-26, standalone IR path: nine ES2015 files of the areas of #9164, #8994 and #9401
still stop at run time, each by name.

| Files | Stop |
| --- | --- |
| `String/prototype/normalize/return-normalized-string{,-from-coerced-form,-using-default-parameter}.js` | normalize of a text the form may change |
| `Symbol/prototype/Symbol.toPrimitive/{prop-desc,redefined-symbol-wrapper-ordinary-toprimitive}.js` | the realm does not hold the method |
| `Proxy/create-target-is-not-a-constructor.js` | a call of `eval` through a proxy |
| `language/types/reference/put-value-prop-base-primitive{,-realm}.js` | a proxy as the prototype of `Number.prototype` |
| `Object/prototype/__proto__/set-cycle-shadowed.js` | an object of `Object.create(proxy)` as a new prototype |

## Implementation Plan

- **normalize.** The algorithm is a library function in the compiler's own language (`src/stdlib/unicode/normalization.ts`),
  as the number formats are; the backend gets no hand-written body for it. Its data are three texts of 16-bit units
  that `scripts/gen-normalize-tables.mjs` writes from the same pinned Unicode 17 files as the old compiler's tables.
  New is one kind of library callee, a constant table (`TextTable`). The row `js.object.string-normalize` replaces
  `js.object.string-normalized-below`: the quick test stays, and where it fails the library answers.
- **`Symbol.prototype[@@toPrimitive]`.** The method moves from the members that only a complete row lists to the values a
  read of their key holds, beside `Date.prototype`'s: one row builder, one table of owners, no case of its own in
  `unheldSymbolKeyOwners`.
- **`eval` as a value.** In a program without realm texts it gets the rung of the other global functions: what is no
  string is its own answer, a string stops by name.
- **A proxy above a primitive.** `js.object.link-proxy` takes a wrapper object, so also `Number.prototype`, and an object of
  `Object.create(proxy)` as the prototype. The one place where a primitive writes (`primitiveSet`) asks the proxy where the
  prototype lacks the key (`byProxyAbove`), and the walk that looks for a Symbol key the realm lacks ends at the proxy. Every other use of a wrapper with a proxy above it stops at `is-proxy`, as an heir with an
  internal slot did before. A new prototype may lead back to the object through a function: `js.object.closes-cycle` finds
  that, the walk of `js.object.inherits` that ends at a proxy. Removed: the case in `ordinarySetPrototype` for a linked prototype (`byLink`), which the realm
  function now answers.

### Acceptance criteria

- The nine files pass, no file of the areas around them is lost, and the 805 proving programs keep their bytes.
- Correctness against Node: all code points, texts of marks and Hangul, long texts; values in function locals as well.
- Quality: no second normalization algorithm on the IR path, no arm that differs from a sibling by a name only.

## Result

The nine files pass. normalize agrees with Node 25.9 (Unicode 17) for each code point of planes 0 to 3 and `0x30000` to
`0x31fff`, and for random texts. The staging files `sm/Symbol/{toPrimitive,conversions,symbol-object-not-unboxed-for-value-to-id}.js`
pass on this branch.

- **Size.** A program that calls `normalize`, or `new URL`, whose host is normalized, grows by about 75 KB (measured:
  441 to 518 KB, and 1,397 to 1,471 KB). Others are unchanged.
- **Speed.** A text that is in its form already takes the same quick test as before (0.18 µs for 240 ASCII characters,
  0.20 µs on main).

What still stops, never with a wrong answer:

- a read of a primitive through a proxy, a wrapper object with a proxy above it, and `Number.prototype` itself after the
  change (`sm/strict/primitive-this-getter.js` needs the read, and a second proxy for one object);
- `eval` through a value of a string that only the run knows (#9734 gives the others their code).

Main at 4f52b39604 failed `tests/issue-3518-native-realm-requirements.test.ts`: the row of `console.createTask` (#9761) named
no abstract operation. It now names `OrdinaryObjectCreate`, the task it makes; no emitted byte depends on that.

The guard for built-in objects that lack a well-known symbol's property left `dynamic-member-access.ts`, which was at its
size limit, for a module of its own, `dynamic-unheld-symbol-owners.ts`.

The merge queue found two lost ES5 files, `throw/S12.13_A2_T6.js` and `try/S12.14_A18_T6.js`: a program that names `parseInt` and
calls its own method `eval` compares the callee with `%eval%`, which no family of `native-realm-requirements.ts` held. It is
now a member beside `parseInt`.
