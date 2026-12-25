---
id: 9151
title: "Arrays that hold instances become Wasm arrays of references, with push, pop and length"
status: done
created: 2026-12-24
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: l
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8948, 9045, 9099, 9115, 9117]
assignee: "ttraenkler/claude-octane"
# 2026-12-24: hooks only; the logic is in `src/ir/classes/proven-array-*.ts` and the `sealed-*.ts` modules.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/builder.ts
  - src/ir/core/nodes.ts
  - src/ir/passes/constant-fold.ts
  - src/ir/functions/function-object-lowering.ts
  - src/ir/prepared-program/program-consumer.ts
func-budget-allow:
  - src/ir/prepared-program/program-consumer.ts::materializePhysicalProgram
---

# Arrays of proven instances

## Problem

#9115 makes arrays of numbers Wasm arrays. deltablue's `OrderedCollection.elms`, richards' `blocks` and raytrace's
`scene.shapes` hold instances of constructors that have structs. They stay ordinary arrays, so each element is found by
a dynamic key, and `push` and `pop` are calls through the runtime.

## Implementation Plan

1. **Facts**, `src/ir/analysis/object-flow/proven-arrays.ts` (was `number-arrays.ts`): the same analysis with the kind of
   element as a result, `number` or `value`. It answers three more uses: `push`, `pop` and a store of a number in
   `length`. Null may be the key of a read, never of a store.
2. **Representation**, `src/ir/classes/proven-array-sites.ts` (was `number-array-sites.ts`): one struct per kind with the
   same slots. `proven-array-elements.ts` says how a vector holds an element: an f64 with a hole, or a reference that
   is null for undefined and for a hole.
   Null, where an array can hold it, is the dynamic undefined in the vector.
3. **Several constructors**, `src/ir/classes/sealed-families.ts`: constructors whose instances reach the same accesses
   share a struct type with the fields that all of them have. So an access reads one slot without a test, and a
   reference that can be to any of them has that type. A reference is tested and cast as it is, not as a dynamic value.
4. **Constants kept as properties** (`Direction.FORWARD = 1;`), `src/ir/classes/constant-reads.ts` (was
   `constant-vars.ts`): a read is the number where the types say that the one store came before it.
5. **Number or null** (`this.v1 = null; ... this.v1 = 4;`): an f64 whose hole is null. It is the slot that #9099 has for a
   number or undefined, with the nullish value as a parameter.
6. **`==` and `!=` of references**: one comparison of references (`sameReference` in `sealed-values.ts`), where both sides are
   known to be instances, null or undefined.

- **Quality criterion:** one analysis and one set of operations for both kinds; no copy; no new module above 400 lines;
  hooks only in `from-ast.ts`. A program without such arrays keeps its bytes. `sealed-instances.ts` was 420 lines:
  the member access is a module of its own now (`sealed-members.ts`).

## Result (2026-12-25)

CPU µs per run, minimum / median, node 22.24, every build in its own process, builds alternating, 4 rounds of 12. The box
was shared (load 9 to 16): the medians vary by 25 % and more between series.

| Program | main 3c14229844 | #9045 and #9115 merged | here | V8 |
| --- | --: | --: | --: | --: |
| richards | 1053 / 1511 | 120 / 207 | 133 / 141 | 109 / 115 |
| deltablue | 2190 / 3653 | 1070 / 1707 | 421 / 463 | 98 / 112 |
| raytrace | 57874 / 73533 | 1735 / 2467 | 1347 / 1475 | 1213 / 1269 |
| navier-stokes | 57362 / 70529 | 14850 / 16301 | 16580 / 17008 | 3187 / 3399 |
| crypto | 65428 / 69898 | 19064 / 22274 | 19087 / 26939 | 3933 / 4005 |

The arrays that navier-stokes and crypto spend their time in hold numbers, as in #9115: their loops have the same code or
a little less, so their differences are the noise of the box.

- **Steps in deltablue**, minimum / median: 1036 / 1660 before, 396 / 650 with families and constants, 375 / 605 with tests of the
  reference itself, 330 / 438 with the elements. These are other series than the table.
- **Checks:** every claim of the analysis is compared with a run of the program, for the five programs above, splay and
  regexp, and for 210 random programs, which answer as node does. The 805 programs of `scripts/prepared-byte-identity.mts` keep the bytes
  they have with #9045 and #9115 merged. Acorn gives 23 of 23 equal syntax trees.

### Review (2026-12-25)

An independent review with targeted programs and several hundred random ones, against node and the parent, found and fixed:

- A program did not compile where two classes with equal fields had a string or an array in the struct that they share.
- `D.length = 5;` for a function `D`, and a store that a read-only property of a prototype prevents, were read as constants.
- `push` with several arguments had the code for long arrays once per argument: 240 arguments took 24 s and 352 kB, and take
  6 s and 140 kB now. It also stopped at the first element beyond the longest array, where the language stores all of them.

The five programs of the table keep their bytes.

### Left out

- Instances kept as properties of a constructor (`Strength.WEAKEST`) are read by name: about 8 % of deltablue.
- `superConstructor.call(this)` stays a dynamic call.
- `Math.sqrt` and `Math.pow` take boxed numbers in raytrace, because the program is not known to leave `Math` alone.
  `this.options.shadows` reads a plain object by name.
- The slow path of an array's `length` is emitted at each read, which keeps small methods from being inlined.

### Correction: the ASCII word scan read raw slots

Acorn as one JavaScript file did not compile any more ("f64 does not convert to
anyref"). A local that is a number or undefined has a slot with a `content`
since #9115, and `ascii-prefix-lowering.ts`, `ascii-radix-lowering.ts` and
`backwardMaskBinding` read the slot without it. All of them now use `readSlot`
and `readLocal` beside `storeInSlot`. Found and fixed by the Acorn lane; test:
`tests/issue-9151-word-scan-slots.test.ts`.
