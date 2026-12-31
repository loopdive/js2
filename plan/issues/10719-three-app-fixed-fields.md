---
id: 10719
title: "No class of a three.js app has fixed fields"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [9664, 9698, 10577]
related: [9324, 9943, 10199]
---

# #10719: No class of a three.js app has fixed fields

## Problem

A program with the scene of #9664 alone has structs. An app that uses the library for seven tasks has none: main at 3432da33a8 runs it 31
times (WasmGC) and 24 times (linear memory) slower than V8 (geometric mean, warm, 2026-12-31). One place is enough to refuse all classes,
and the app has several. Each of them hides the next.

| Place in the app                                                    | What the analysis takes it for                                      |
| ------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `window.__THREE__ = REVISION`                                       | a change that `Object.keys` may not survive (#10577)                |
| `if (typeof __THREE_DEVTOOLS__ !== "undefined") …`                  | code that runs, in the audit for `Object.keys` only                 |
| `this.spaces[name]`                                                 | in that audit, a way to `Object.prototype` and from there to all    |
| `intersects.sort(byDistance)`                                       | a conversion of each element to text                                |
| `Object.keys(attributes)`, `Object.assign({}, attributes)`          | code that takes out what the object holds                           |
| `console.error("…", geometry)`, whose `attributes[name]` are stored | own `toString` methods of `attributes`                              |
| `vector[u] = …` in `buildPlane("z", "y", "x", …)`                   | a store under any name                                              |
| `Array.isArray(material)`                                           | a use that only an ordinary object answers                          |

## Implementation Plan

Target structure: each place is answered in the module that asks the question today, and nothing is known about three.js.

1. `object-flow/object-statics-audit.ts` (new): the audit for `Object.keys` is a kind of `Audit` like the one for boxes, and says itself
   which finding matters. The list of kinds that `Audit` took for it goes. A store of another global by its name does not matter.
2. `object-flow/evaluation.ts`: the audit skips what an absent global name decides, as the other analysis does: one `#certain` for both.
3. The audit for `Object.keys` asks `LeadingKeys` (#9698) whether a key can be `__proto__` or `constructor`, as the types of the same program
   do. The audits for package reach, lockdown and boxes stay as strict as they are: somebody else writes the texts there.
4. `object-flow/conversions.ts`: `sort` with a function compares no texts; `Object.keys` and its like take nothing out.
5. `object-flow/text-methods.ts`: under a key that is not spelled, only something callable is a method of the console.
6. `object-flow/passed-names.ts`: the names that calls pass count for each access, not only for a called method (#9324), unless the build
   guards its keys. `classes/sealed-facts.ts` keeps what is known for each name (`choices`), `classes/sealed-members.ts` tries them in turn.
   The chain of tests is the one that `dynamic/guarded-keys.ts` has: both use the new `dynamic/named-keys.ts`.
7. `classes/general-uses.ts`: an instance answers `Array.isArray` itself.

Acceptance:

- Correctness: `tests/issue-10719-app-classes.test.ts` compares each place with Node on both backends, and says for each what must stay an
  ordinary object. The tests of #9324, #9664, #9943, #10199 and #10577 stay green.
- Speed: the app without animation runs in at most a fifth of today's time on both backends. Octane and Acorn stay as they are.
- Quality: no second chain of name tests, no second rule for conditions, no list of names of three.js.

## Result

The app without its animation, median of five processes in ms, warm, Node 25, 2026-12-31. The branch holds `claude/acorn-structs-main` at
ce8fab3f95. All answers are those of V8.

| Task     |   V8 | WasmGC | Linear memory |
| -------- | ---: | -----: | ------------: |
| matrix   | 0.85 |   0.77 |          0.82 |
| vector   | 1.64 |   2.62 |          2.37 |
| scene    | 2.68 |   3.71 |          3.39 |
| geometry | 0.96 |   4.83 |          3.89 |
| raycast  | 3.75 |  37.06 |         28.80 |
| culling  | 0.74 |   1.99 |          1.53 |

Geometric mean: 2.5 times the time of V8 on WasmGC and 2.2 times on linear memory. Main at 3432da33a8 takes 36 and 26 times for the same
six tasks. The optimized modules shrink from 2.49 to 1.17 MB and from 3.44 to 1.72 MB.

What the review changed: a comparator can answer with an instance, whose `valueOf` then runs. And an object can find its constructor by a
text that the program puts together (`"xconstructor".slice(1)`) while `Object.keys` stays as it is: the types follow such texts now
(`LeadingKeys.giveFromParts`). Where no `Object.keys` stands beside a computed read, such texts are still not followed, as before (#9943).

## Not in here

- **Animation.** `PropertyBinding` of three.js stores and reads fields under names that it cuts out of texts with patterns
  (`this.targetObject[this.propertyName]`). Any object can be the target under any name, so an app that uses it has no structs, and
  neither has the whole library. This needs a design of its own, so the limit of calls for the whole library stays as well.
- **Raycast and geometry.** `BufferAttribute.getX` reads typed arrays of several kinds, and `attributes.position` is a general read, after
  which each call is dynamic.
