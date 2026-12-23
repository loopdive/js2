---
id: 8857
title: "Prepared path: sloppy constructors allocate compact records, and a named site remembers the shape it read"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: m
feasibility: hard
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [7354, 7983, 8829, 8841]
---

# #8857: hidden classes for ordinary sloppy constructors

## Problem

A compact record (#7983) keeps the fields of a small object in Wasm fields under a shared shape. Octane's richards,
deltablue and splay got none: `smallConstructor` recognizes only the prologue of strict code, and a sloppy function binds
`this` in two steps, also after #8829.

Recognition alone makes richards slower (3.32 → 4.42 ms CPU). The generic `js.object.get` searches the slots of a record
one after the other, and it turns a record into an ordinary object to look for an inherited property, so each record was
lost at its first method call.

## Implementation Plan

| Module | Change |
|---|---|
| `sloppy-receiver-prologue.ts` | new: gives both steps of the sloppy prologue one function, `__sloppy_receiver`. Every recognizer then sees the three instructions of strict code, and only `bindsReceiver` knows that there are two functions |
| `record-site-access.ts` | new: a named read or write first tries the slots that the constructors of the module give the key (one key comparison), then the cache of the site, then the original call |
| `record-site-cache.ts` | new: what a site remembers. For a record: its shape, and the slot of an own key or the live cell of an inherited one, with the identity and insertion count of each prototype passed on the way (at most two). For an object in a module variable (`Direction.FORWARD`, `Strength.weaker`, a script variable): the object and its own cell |
| `global-locals.ts` | new: which locals hold a global, proved by dominance or as a hint |
| `compact-record-sites.ts` | the prologue check folds into `savedReceiver`. In a module with site caches any constructor of at most `RECORD_WIDTH` fixed fields qualifies, also with fewer than three, and one that is no module variable |
| `record-shadowing.ts` | new: an assignment that shadows an inherited data property appends to the record (`node.left = x` with `Node.prototype.left = null`) instead of leaving it |
| `compact-records.ts` | a grouped copy (`this.a = this.b`) leaves a record as it is |

Why a hit is right: a shape fixes the own keys, and a deletion, an accessor, an attribute change and a freeze all turn the
record into an ordinary object, which has the empty shape (never cached). A cell keeps its identity while the property is
live; deletion and conversion to an accessor clear its value, so only a null value needs a look at the flags. An intermediate prototype can only
start to shadow the key through an insertion or another parent, and both are compared.

The site caches and the wider choice of constructors apply to modules without receiver layouts (`recordsOnly`, fewer than
128 distinct written names). With both, Acorn's self-parse was 12 % slower (46.7 → 52 to 54 ms), so it keeps its bytes.

Acceptance: every row of `tests/issue-8857-sloppy-record-sites.test.ts` agrees with node; programs without a constructor
call keep their bytes; richards and deltablue read their fields without the generic Get.

Code quality: the caches live in modules of their own, no recognizer learns a second prologue, the files that #8393 edits
change by a few lines.

## Result

CPU time per run, node 22.24, V8 defaults, no wasm-opt, five interleaved rounds in separate processes, minimum, in ms, on a
shared box (2026-12-23, base `1df5b010e9`: main and #8829). `a` is the recognition alone.

| Bench | Base | a | This change | | Bytes |
|---|--:|--:|--:|--:|--:|
| richards | 3.30 | 4.36 | 2.54 | -23 % | 245,974 → 399,602 |
| deltablue | 7.36 | 7.98 | 5.26 | -28 % | 298,599 → 512,243 |
| splay | 8.78 | not repeated | 8.78 | none | 220,421 → 328,949 |
| crypto | 265 | | 269 | none (noise) | 632,799 → 647,156 |

- One run of richards missed about 243,000 times at its named sites while the records were still lost at the first method
  call. Now 3,550 reads fill a cache again (`run` on four kinds of task) and 4,250 reach the generic Get. In deltablue
  the reads left are `length`, `push`, `pop` and elements of arrays, about 37,000 per run.
- Acorn: `tests/dogfood/acorn-prepared-standalone-corpus.mjs` 23 of 23 trees and 2 of 2 API cases, bytes equal to the base.
- `scripts/prepared-byte-identity.mts`, rows 0 to 11: no difference.
- The code of these programs grows by half to two thirds: each site holds its tests in place, and `if (typeof this is a function) read else read` doubles
  many of them.

Not tested: `Object.setPrototypeOf` ends at the run-time abort on this path today, for both sides. The caches compare the
prototype, which the rows with one shape and several prototypes cover.

Next: arrays at named sites (`length`, 18,000 of deltablue's reads), one site for the doubled read, and writes at slots
that no constructor names.
