---
id: 9508
title: "`x instanceof F` is one Wasm type test where F's instances are structs"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8948, 9117, 9425, 9433]
assignee: "ttraenkler/claude-octane"
---

# `instanceof` with structs

## Problem

`x instanceof F` reads `F.prototype` and walks the prototypes of `x`, also where F is a sealed constructor (#8948), whose instances
are Wasm structs with a type of their own.

### Measured (2026-12-25, on 64e5bdbf90)

A list of 300 pairs whose `car` is a pair, a number or a string, walked by `while (x instanceof Pair)` with a second `instanceof` for each
`car`, wasm-opt O4: 15 µs CPU per walk, V8 0.61 µs. The study `gaps-2026-12-25.md` measured Boyer 24.9 → 6.8 ms with a patch that assumed the
proof and with `sc_Pair` as a struct. Octane's richards, deltablue, raytrace, crypto, navier-stokes and splay contain no `instanceof`.

## When the type test is the language's answer

`x instanceof F` asks for `F[Symbol.hasInstance]`, which `Function.prototype` answers with a search for `F.prototype` among the
prototypes of `x`. The analysis (`analysis/object-flow/`) knows for each place which functions and objects get there, for each
object which prototypes it ever has, and when a property is stored last.

**F.** The right side is always one function object of the program. So it is callable, there, and no bound function. It has a `prototype` of its
own, which was always an object; its properties are all spelled, no code outside has it, and neither it nor anything above it has a symbol as a key,
so there is no other `Symbol.hasInstance`. (The one of `Function.prototype` is read-only in the language.) Otherwise the site stays as it was, with
its TypeErrors.

**An instance of a sealed constructor S always passes** if

1. the last store of `F.prototype` was before the first instance of S. While there is such an instance, `F.prototype` is therefore one known
   object P. This covers a prototype that is replaced before the first instance, and rules out one that changes later.
2. from S's instance up to P each step has exactly one prototype object in the whole run, which nobody replaces. An object whose keys are not all
   spelled, or that code outside has, ends the proof: `o[k] = v` can be a store to `__proto__`.

So S can be F itself, a function whose prototype comes from `Object.create(F.prototype)` or `new F()`, or one that shares F's prototype.

**Every other value never passes** if no object that `F.prototype` *ever* was can be among its prototypes, over all prototypes that these objects
ever have. "Ever" matters: before a replacement, the test asks for the old one. A value of unknown origin can have what code outside the file has as
a prototype, what the file sets on unknown objects, and every built-in prototype (`JSON.parse("[1]")` with `F.prototype = Array.prototype`). The
analysis does not know what each built-in prototype inherits from, so where a value has one, it counts as having all of them. `F.prototype` itself does not pass by being that object, only if it
inherits from another one that F had. Primitives never pass.

This gives for each site:

| Instances that pass | Other values | Code |
| --- | --- | --- |
| only these get there | none | `true` |
| none | never pass | `false` |
| some | never pass | the type test |
| some | one may pass (`Object.create(F.prototype)`, `setPrototypeOf`, `__proto__`, a class that is no struct) | the type test, then the walk |
| none | one may pass | the walk, as before |

Both operands are evaluated in every case, the left one first, so effects and the errors of a `let` that is not there yet stay.

## Implementation Plan

1. **Facts and lowering** in one new module, `src/ir/classes/sealed-instance-tests.ts`, the shape that `sealed-addends.ts` has. The walk moves
   there from `sealed-instances.ts`. The places come from `sealed-places.ts` and the view from `sealed-facts.ts`, so a function with a body
   for each call of its helper (#9117) has its own answer.
2. **Reuse:** `comparesPrototypes` of `general-uses.ts` becomes a function and answers the question for `Symbol.hasInstance`; `isInstance`
   and `isOneOf` make the test, which knows a reference from a field without a cast.
3. Several constructors that pass, and no other struct at the place: one test of the closest class above them, else one test for each.

- **Correctness:** each point above is a case that answers as node does, and random programs with constructors that inherit from each other.
- **Quality:** the generic walk exists once; no second proof about `Symbol.hasInstance`; no module above 300 lines.

## Result (2026-12-25)

wasm-opt O4, node 22, µs CPU per walk over the list, minimum / median, 4 processes of 12 × 2000 runs, alternating, shared box:

| Program | base | here | V8 |
| --- | --: | --: | --: |
| list of pairs, numbers, strings and null | 15.00 / 22.21 | 0.45 / 0.55 | 0.61 / 0.63 |
| the same with one `Object.create(Pair.prototype)` in it, so the walk stays for other values | 14.08 / 21.61 | 1.94 / 2.55 | 0.61 / 0.74 |

The loop holds one `ref.test` for each `instanceof` and no call.

### Checks

- `tests/issue-9508-instanceof-of-structs.test.ts`: about 45 programs that answer as node does, each with what is known at its `instanceof`s, and
  random programs (`tests/helpers/random-instance-program.ts`). 28 seeds ran once; two stay in the test.
- Octane's richards, deltablue, raytrace, crypto, navier-stokes and splay, and Acorn as one JavaScript file, keep their bytes.

- An independent review with about 1,390 programs found three wrong answers, all with built-in prototypes, and nothing else: values from outside
  and errors with `F.prototype = Array.prototype` or `Error.prototype`, and `Symbol.hasInstance` on `Error` under `class E extends RangeError`.
  The analysis now knows that the kinds of errors inherit from `Error`, and the walk over prototypes takes built-in ones as above. Each case is a
  row of the test.

### Refactored

`sealed-instances.ts` loses the walk (256 → 226 lines), and `comparesPrototypes` is no private method any more.

### Left out

- Octane's Earley-Boyer is not faster yet: `sc_Pair` is no struct on this base. Another issue does that.
- An object with stores under keys that are not spelled counts as one that may inherit from the stored values. Such a store to `__proto__` ends the
  program today ("unsupported"), but this module does not rely on that. If Boyer's vectors of pairs reach its tests, they keep the walk for values that are no pair.
- Primitives are not told apart before the walk where another value may pass.
- Instances of a class that `extends` another are no structs (#9425), so they take the walk.
