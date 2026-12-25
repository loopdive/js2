---
id: 9480
title: "A proven array that nothing changes is one Wasm array, of int32 where the facts say so"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9115, 9151, 9411, 9433]
assignee: "ttraenkler/claude-octane"
---

# Arrays without a header

## Problem

A proven array (#9115, #9151) is a struct with a prototype, a vector and a second array for the keys that are no index. The vector is a
struct with a length and the elements. So `[0, 1, 2, 3, 4, 5, 6, 7, 8, 9]` takes three objects with 176 bytes, and each leaf of Octane's
splay holds one. A read of `length` contains the code for the second array, which almost no program has.

### Measured (2026-12-25, on 59d2455fcb)

CPU profile, wasm-opt O4: splay spends 74 % of its samples in the garbage collector. deltablue spends 34 % in its own function, the
rest in small functions, 10 % in the largest; the collector takes 3 %.

splay with the module's text changed by hand, µs CPU per run, minimum / median / mean, 4 processes with 40 windows of 20 runs, alternating:

| The array of a leaf | bytes | CPU |
| --- | --: | --: |
| as compiled | 176 | 2850 / 3940 / 4478 |
| int32, header and vector | 128 | 2686 / 3535 / 3982 |
| f64 behind a header, no vector | 136 | 2359 / 3539 / 3835 |
| int32 behind a header, no vector | 96 | 2108 / 3492 / 3748 |
| int32 and nothing else | 64 | 1713 / 2986 / 3250 |

For deltablue, #9411 measured 194 → 168 µs with a trap in place of the code for the second array in `length`.

## Implementation Plan

1. **Facts**, `src/ir/analysis/object-flow/proven-arrays.ts`: an array has a kind of element and a **form**. `fixed` is one that a literal
   makes and that no store, `push`, `pop` or write of `length` reaches; every other one is `growing`. A fixed array whose elements are
   all int32 and that has no hole gets the element kind `int32`. Where one place finds arrays of both forms, all of them are growing;
   where it finds int32 and other numbers, all are numbers.
   - int32 only for fixed ones: a hole, a read past the end and growth need a value that is no int32, and an i32 has none to spare. A
     read past the end of a fixed array is decided by the index and gives undefined.
2. **Representation**, `src/ir/classes/sealed-shapes.ts`: a class shape can say that its instance is a sequence of elements instead of
   a struct. So a fixed array goes through fields, parameters, results, locals and tests on the paths that references to
   instances have, and `vec.*` reads it. No second kind of reference. Undefined beside null has no such instance: that place stays dynamic.
3. **Operations**, `src/ir/classes/proven-array-sites.ts`: reading is one class for both forms; the growing form adds the second array and
   the changes.
4. **`length` of a growing array** asks the second array by one call of the runtime instead of the code of a dynamic read.

- **Quality criterion:** element kind and form are parameters of one path; no lowering is copied; no module above 400 lines.

## Result (2026-12-25)

Wasm-opt O4, node 22.24, µs CPU per run, base 59d2455fcb and this branch in alternating processes on a shared box (load 4 to 8).

| Program | base, min / median / mean | here | windows |
| --- | --: | --: | --- |
| splay | 3580 / 4541 / 5209 | 2385 / 3871 / 4042 | 6 processes of 40 × 20 runs |
| deltablue | 199 / 319 / 299 | 194 / 216 / 249 | 8 processes of 40 × 500 runs |
| navier-stokes | 4373 / 5214 | 4387 / 6915 | 5 processes of 12 × 20 runs |
| crypto | 7157 / 11000 | 7028 / 11278 | 5 of 12 × 10 |
| raytrace | 814 / 1179 | 821 / 1162 | 5 of 12 × 100 |
| richards | 79 / 102 | 79 / 98 | 5 of 12 × 1000 |

- **splay:** 22 % less on the mean, the honest number where the collector does the work. The array of a leaf is one object of 64 bytes.
- **deltablue:** the minimum hardly moves (a shorter series before gave 205 against 227 µs, the other way), and the mean differs by less than the
  spread of the series. So a gain is likely but not shown. The code for the second array in `length` is one call now, and the module is 1 % smaller.
- **The other four** show no difference: the minima agree within 2 %. The arrays that navier-stokes and crypto spend their time in are written, so
  they stay growing arrays of f64. The medians vary by 30 % with the load.

### Checks

- `tests/helpers/array-claims.ts` compares the claims with a run in node: a fixed array has at the end what it had at first, and one of
  int32 holds nothing else. This holds for the fixtures and for Octane's richards, deltablue, raytrace, splay, navier-stokes and crypto.
- `tests/helpers/random-array-program.ts` makes programs with arrays in fields, variables, parameters and arrays, some of them changed.
- Acorn as one JavaScript file compiles to a valid module. The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.

### Refactored

`proven-array-sites.ts` was 388 lines with the operations and the sites in one: `proven-array-forms.ts` has the two forms and what makes
them, and the sites are 85 lines. `tests/helpers/sealed-claims.ts` imported a function that a merge had renamed, so #9117's random programs
failed on the base; they pass again.

### Left out

- An array that is only changed inside its length (`a[i] = x`) stays growing: no fact says that `i` is below the length.
- int32 in growing arrays (crypto's digits): a hole has no int32 to stand for it, and crypto fills its digits from the end, which makes holes.
- `[]` counts as an array of any values, so it does not share a place with arrays of numbers.
- The slow path of a store into a growing array is still a dynamic store at its place.
