---
id: 8523
title: "Prepared path: a call of a built-in with a constant key is written out at its site, and a key known at run time aborts"
status: done
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7557, 7574, 7580, 7692, 8455, 8509]
---

# An own key known only at run time

A call through a value goes to the realm's built-in caller, with one exception: `f(o, "x")`, whose second argument is a
constant. That form is written out at its site for every built-in the value may be, because
`Object.getOwnPropertyDescriptor(o, key)` needs the constant. The realm may lack a property of Object.prototype or
Function.prototype, and "absent" would then be a wrong answer. With an unknown key the query of these two objects aborts,
whatever the key is.

`propertyHelper.js` of test262 has such calls. The exception is the second step of #8509.

The guard also missed a way to reach the two objects. The realm holds the root's methods where the source reads
`Object.prototype`, and `Object.getPrototypeOf(x)` counted as a call that reads nothing. So main answers, on 2026-12-22:

| Program | main | node |
|---|---|---|
| `Object.getPrototypeOf({ a: 1 }).hasOwnProperty("toString")` | `false` | `true` |
| the same with `Object.hasOwn`, `Object.getOwnPropertyDescriptor`, `Reflect.getPrototypeOf` | absent | present |
| `Object.getPrototypeOf(function () {}).hasOwnProperty("constructor")` | `false` | `true` |
| `Object.getPrototypeOf({}).added = 7; "q".added` | `undefined` | `7` |

## Implementation Plan

The realm already answers this question at run time: `js.object.unheld(object, key, selector)` (#7692), used by reads with a
computed key.

| Module | Change |
|---|---|
| `src/ir/program/own-property-guards.ts` | `unlessUnheldOwnKey`: where the object is one of the two and the key is unknown, abort only if the realm left out that key |
| `src/ir/program/own-property-guards.ts` | one table of the two partly held objects (`PARTIAL_PROTOTYPES`); Function.prototype is also asked for where the program can only obtain it |
| `src/ir/program/builtin-prototype-keys.ts` | `constructor` joins the keys Function.prototype may lack |
| `src/ir/objects/source-plain-objects.ts` | a source that spells `getPrototypeOf` holds the root |
| `src/ir/program/own-property-guards.ts` | `unlessStringObject`: abort only if the String object owns that index |
| `src/ir/program/string-own-properties.ts` | `stringObjectOwnsIndex`, from the existing `indexOfKey` |
| `src/ir/program/dynamic-object-statics.ts` | passes the converted property key, not the argument; `hasConstantObjectStaticKey` goes |
| `src/ir/program/dynamic-prototype-methods.ts` | the exception goes: every call through a value reaches the caller |

- The identity tests stay in front, so a query of any other object runs as before.
- A comparison with a list of keys would be wrong: the realm installs `call`, `apply` and `bind` only where the source
  spells them, so the list depends on the program.
- No shared function and no name is added. `js.object.unheld` gets a fourth access, `own` (see Review).
- The scan goes by the name `getPrototypeOf`, not by how the source spells `Object`. A guard in every own-key query would
  need no scan, but it makes each such program hold the root's methods: 5,152 bytes for a program that never reads a
  prototype.

Acceptance

- Correctness: programs with keys known only at run time equal node or end in the named abort, never another answer.
  Typed output and the JS host byte-identical.
- Speed: no loop more than 5 % slower (not met for two calls, see Result).
- Quality: one exception less, no second list of keys.

## Test cases moved here

Each pinned an abort or a refusal. The first is right since this change; the others were outdated on main already
(checked at 6609241946 and 059edb3e54). The new expectation is node's answer where the program answers.

| Test file | Case | Now |
|---|---|---|
| `tests/issue-7557-function-call.test.ts` | an own-property query of Function.prototype through `call` | `true`, and `false` for an absent key and for a function's own `call` |
| `tests/issue-7580-object-statics.test.ts` | `Object.freeze(Object)` | frozen, as in node; the abort stays pinned with Array.prototype |
| `tests/issue-7580-object-statics.test.ts` | `sort` of a frozen array | the TypeError, and the array is unchanged |
| `tests/issue-7580-object-statics.test.ts` | ToString and `+` of `Object.create` held as a value, two rows (outdated since #8631) | the NativeFunction text |
| `tests/issue-7692-computed-key-absent.test.ts` | a read of `map` off an array after a write to Object.prototype | the method, because the source spells `map`; the abort stays pinned with a key built at run time |
| `tests/issue-7354-m-refusals.test.ts` | `Object.assign(o, {})` | no refusal at compile time: the abort where the call runs |

## Result

Measured 2026-12-22, 19:27 to 20:26Z, three compilers on the same main (059edb3e54): main, #8455 (53207c2de5), and this
change. Target `standalone`, Prepared path required, a fresh process for each compile and start, in turn, on a shared
machine.

| File | main | #8455 | #8523 |
|---|---|---|---|
| `Object/defineProperty/15.2.3.6-4-100.js`, compile CPU, 2 runs | 8.8 / 8.3 s | 9.1 / 8.8 s | 7.5 / 7.6 s |
| the same, bytes | 303,823 | 304,479 | 282,613 |
| `Array/prototype/map/name.js`, 2 runs | 8.7 / 7.6 s | 8.5 / 8.1 s | 7.9 / 7.8 s |
| the same, bytes | 302,883 | 303,539 | 281,668 |
| `TypedArray/prototype/reverse/name.js`, 3 runs | 33.8 / 30.3 / 32.3 s | 32.1 / 31.2 / 34.9 s | 28.5 / 30.8 / 29.9 s |
| the same, bytes | 1,050,294 | 1,051,947 | 1,015,625 |
| the first two files at start: CPU, peak memory | 36 to 51 ms, 67 MB | 27 to 32 ms, 67 MB | 19 to 24 ms, 50 MB |

- Answers: of 93 programs that query or write built-in prototypes, main answers 16 wrongly. Here 14 of them equal node and
  2 end in the named abort (`Object.getOwnPropertyNames` of the root, and all own keys of Function.prototype). No program
  gives a wrong answer.
- Byte-identical to main: typed code (`standalone`, JS host, and Prepared), untyped code for the JS host and in the ordinary
  pipeline, and a Prepared program without a built-in as a value.
- Bytes of small programs. The fourth holds the root's methods now, which it needs for a right answer:

| Program | main | #8455 | #8523 |
|---|---|---|---|
| only `Object.getPrototypeOf(x) === null` | 27,319 | 27,319 | 27,319 |
| only `x.hasOwnProperty(k)`, the key known at run time | 87,485 | 87,485 | 87,485 |
| only `Object.getPrototypeOf(Int8Array)` | 64,262 | 64,262 | 64,262 |
| both of the first two in one program | 87,961 | 87,961 | 94,484 |
| the loops below (built-ins held as values) | 132,289 | 132,682 | 133,512 |

**Known difference, as on main:** the realm does not hold V8's own `stack` of an error, so `Object.hasOwn(new Error("x"), "stack")`
is `false` (node: `true`). No standard names that property.

### Loops: what gets slower, and why that is accepted

Calls through a value, 100,000 calls. Median of 41 runs; `defineProperty`: of 25 runs, the best of three rounds.

| Call | main | #8523 |
|---|---|---|
| a source function, `f(o, "x")` | 4.2 ms | 1.7 ms |
| a source function, `f(o, k)` | 1.9 ms | 1.9 ms |
| `f = Object.getOwnPropertyDescriptor`, `f(o, "x")` | 24.6 ms | **35.0 ms** |
| the same, `f(o, k)` | 26.2 ms | 28.0 ms |
| `f = Object.defineProperty`, `f(o, "x", d)` | 16.0 ms | **28.8 ms** |

- The two bold rows break the limit of 5 %. They are accepted (project coordination, 2026-12-22): these calls had a copy of
  the algorithm at their site; they now use the shared caller, as a call with a variable key already does on main. The copies
  cost about 21 KB in each of the first two files above, and 1.0 s and 0.3 s of compile time (mean of two runs).
- A source function called with a constant string gains, because main tested for every built-in in front of it.
- The limit: only a call through a value is affected. A direct call, `Object.defineProperty(o, "x", d)`, is not:
  the program of direct calls is byte-identical (31,310 bytes).
- The shared caller can get cheaper for every built-in called through a value: it compares with the general `===` for each
  built-in and reads arguments it does not use. Patched by hand in the finished module, the fastest of 7 runs (3 million
  calls) went from 660 to 527 ms and from 785 to 619 ms; the medians, on a loaded machine, from 775 to 694 ms and from 873
  to 880 ms. It is a step of its own after this one.

## Review

A review with fresh context (2026-12-22, `4e03f418be` against 53207c2de5, 201 programs against Node 24.24) found no wrong
answer and one defect:

```js
var has = [Object.hasOwn, Object.keys][0]; var e = new Error("x");
var out = String(has(Object.prototype, "stack")) + e.message; // node and #8455: "falsex"; here: the run-time abort
```

- **Cause:** the guard asked `js.object.unheld` with the access `delete`, which answers yes for V8's error keys (`stack`,
  `captureStackTrace`, `stackTraceLimit`, `prepareStackTrace`) on any object. No prototype owns one of them.
- **Fix:** the access `own` skips these keys and stops at the object itself. It costs 8 bytes in each of the three files
  above. Two programs that aborted before this change too answer as node now: `hasOwnProperty` of Object.prototype with
  `stack` built at run time, and `getOwnPropertyDescriptor` of a proxy of Object.prototype.
- The guards take the key as one operand, `{ key, known }`, in place of two parameters.
- Left as they are: `whereUnheld` and `unheldSymbolKeyTests` both add a key test to an owner test, but the first asks a
  function only for the owner, and the second compares in line. One helper for both would change the code of every program
  with symbol keys.

## Merge with main, 2026-12-23

#8547 (PR 8610) changed the same guard: in a program that lists own keys, only a key the object does not store aborts. For a
string key this change asks the realm that already (`js.object.unheld`), so the rule of #8547 stays only for the well-known
symbols (`unlessStored`).

Checked on main ad139a145c with #8455, with and without this change, against Node 22.23.5: 216 programs that ask Object.hasOwn,
Object.getOwnPropertyDescriptor or a call through a value for an own key of the root, Function.prototype and the prototypes of
Array, String, Date and Symbol, with and without `Reflect.ownKeys` in the program. 138 answer as node on both sides, 57 aborted
before and answer as node now, 21 abort on both sides. No answer is wrong.

Among the 57 are the root's `__proto__` and the Annex B methods (`__defineGetter__`). Since #8547 the realm stores them wherever
a program names them or uses a computed key; main still aborts, because a fixed list says the root may lack them, and this change
asks the realm. A call of the `__proto__` getter or setter still aborts. The row for `__proto__` in this issue's
test file and three rows of `tests/issue-7574-object-value.test.ts` pinned these aborts; they compare with node now.

**A definition in a loop.** `for (const prop of props) Object.defineProperty(Object.prototype, prop, …)` ends in the same abort on
main and answers as node here (2026-12-23, 5ee24f66ed against main 6fa09e99ad). The six test262 files
`Temporal/**/string-shorthand-no-object-prototype-pollution.js` start with it.
