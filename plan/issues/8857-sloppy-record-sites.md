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
| `sloppy-receiver-prologue.ts` | new: gives both steps of the sloppy prologue one function, `__sloppy_receiver`. Every recognizer then sees the three instructions of strict code, and only `receiverPrologue` knows that there are two functions |
| `record-site-access.ts` | new: a named read or write first tries the slots that the constructors of the module give the key (one key comparison), then the cache of the site, then the original call |
| `record-site-cache.ts` | new: what a site remembers. For a record: its shape, and the slot of an own key or the live cell of an inherited one, with the identity and insertion count of each prototype passed on the way (at most two). For an object in a module variable (`Direction.FORWARD`, `Strength.weaker`, a script variable): the object and its own cell |
| `global-locals.ts` | new: which locals hold a global, proved by dominance or as a hint |
| `compact-record-sites.ts` | the prologue check folds into `receiverPrologue`. In a module with site caches any constructor of at most `RECORD_WIDTH` fixed fields qualifies, also with fewer than three, and one that is no module variable |
| `record-shadowing.ts` | new: an assignment that shadows an inherited data property appends to the record (`node.left = x` with `Node.prototype.left = null`) instead of leaving it |
| `compact-records.ts` | a grouped copy (`this.a = this.b`) leaves a record as it is |
| `src/ir/program/dynamic-member-access.ts` | a named read of a value that is an object or a function (`this` of sloppy code) is one Get. It was the same Get twice, behind a test of the kind |

Why a hit is right: a shape fixes the own keys, and a deletion, an accessor, an attribute change and a freeze all turn the
record into an ordinary object, which has the empty shape (never cached). A cell keeps its identity while the property is
live; deletion and conversion to an accessor clear its value, so only a null value needs a look at the flags. An intermediate prototype can only
start to shadow the key through an insertion or another parent, and both are compared.

All of this applies to modules without receiver layouts (`recordsOnly`, fewer than 128 distinct written names). With site
caches and receiver layouts together, Acorn's self-parse was 12 % slower (46.7 → 52 to 54 ms). Records without site caches
are slower too (below), so a module with receiver layouts keeps the two-step prologue and ordinary objects.

Acceptance: every row of `tests/issue-8857-sloppy-record-sites.test.ts` agrees with node; programs without a constructor
call keep their bytes; richards and deltablue read their fields without the generic Get.

Code quality: the caches live in modules of their own, no recognizer learns a second prologue, the files that #8393 edits
change by a few lines.

## Result

CPU time per run, node 22.24, five interleaved rounds in separate processes, minimum, in ms, on a shared box (2026-12-23).
Base: `5fd28e6aa0`, which is main `837d79f823` (with the neutral instructions of #8446) and #8829.

| Bench | Base | This change | | Base, O4 | This change, O4 | | Bytes |
|---|--:|--:|--:|--:|--:|--:|--:|
| richards | 3.29 | 2.10 | -36 % | 2.81 | 1.68 | -40 % | 245,696 → 366,659 |
| deltablue | 8.22 | 4.94 | -40 % | 6.82 | 4.54 | -33 % | 295,083 → 465,891 |
| splay | 15.8 | 15.0 | none (noise) | 14.4 | 15.1 | none (noise) | 220,600 → 311,648 |
| crypto | 242 | 243 | none (noise) | 230 | 226 | none (noise) | 598,523 → 588,315 |

A round of deltablue took 7.36 → 4.76 (-35 %) on a quieter box.

The parts, on main `4457040f2b`, six rounds: richards 3.32 → 2.55 with the records and caches → 2.09 with the single Get;
deltablue 7.36 → 5.36 → 4.76.

Records in a module with receiver layouts (128 or more written names). `-wide` is the bench with a function that writes 130
more names; five to six rounds:

| Bench | Base | Records without site caches | Ordinary objects |
|---|--:|--:|--:|
| richards-wide | 3.35 | 4.39 (+31 %) | bytes of the base |
| deltablue-wide | 7.38 | 8.17 (+11 %) | bytes of the base |
| crypto | 239 | 254 (+6 %) | bytes of the base |

- Acorn: `tests/dogfood/acorn-prepared-standalone-corpus.mjs` 23 of 23 trees and 2 of 2 API cases. 3,345,553 → 3,345,459
  bytes; with main's `dynamic-member-access.ts` the bytes are main's, so the single Get is the only difference. The
  self-parse takes the same time within the noise (48.8 and 49.5 ms, three rounds; 48.3 and 48.8 ms, five rounds, before).
- `scripts/prepared-byte-identity.mts`: no difference in 405 of 805 rows against main `abdaae065a`, nor in 140 rows against
  the base above. No program of that list reads a
  property of `this`, so it shows only that other programs keep their bytes.
- The code of these programs grows by 41 to 58 %: each site holds its tests in place.

Not tested: `Object.setPrototypeOf` ends at the run-time abort on this path today, for both sides. The caches compare the
prototype, which the rows with one shape and several prototypes cover.

Next: site caches in modules with receiver layouts, arrays at named sites (`length`, 18,000 of deltablue's reads), and
writes at slots that no constructor names.

## Landing on main (2026-12-24)

Merged with main `94ce923c9` together with #8813, #8871 and #8875. CPU time per run in ms, node 22.24, minimum of three
interleaved rounds of three in separate processes, shared 4-core box. Main is `93444e9a1`.

| Bench | Main | This branch |
|---|--:|--:|
| richards | 3.41 | 1.66 |
| deltablue | 5.96 | 2.87 |
| raytrace | 67.4 | 65.5 |
| splay | 10.8 | 10.2 |
| crypto | 248 | 238 |
| navier-stokes | refused | 122 |

raytrace, which was not measured before, took 82 ms with records: nearly all its objects come from one function that
forwards to `initialize` (`Class.create()`). That function names no field, and its one site meets every class. So
where fewer than half of the `new` sites name a known constructor (`mostlyKnown` in `compact-record-sites.ts`; raytrace
3 of 9, splay 4 of 5, deltablue 33 of 34), only the strict constructors with three fields or more allocate records, as
before this issue. Records for raytrace's three known sloppy constructors alone cost 5 % (68.2 against 65.0 ms, median of
seven rounds).

A review with fresh context compared 16 random programs of 20,000 steps and about 100 written ones with Node and found no
wrong result. Its findings:

| Finding | Answer |
|---|---|
| The first version of the rule took the records from every constructor: a strict program with one hot constructor and a few cold unknown ones got 18 % slower than main | Fixed as above, 478 against 636 ms on main; row in `issue-7983` |
| The test for a plain prototype was written three times | One `guardOrdinaryObject`, the caller chooses what follows |
| Two copies of the walk that retypes a module | `retype-module.ts`, used by both passes |
| `specializeRecordSites` nests seven closures | Kept: they share the site's locals and the module under construction, and each is short |
| Four issues in one pull request | Kept: the branches were finished and measured together |

The programs of the table keep their bytes across these fixes, except raytrace, whose bytes are those of ordinary objects.

`tests/issue-7983-compact-records.test.ts` and `tests/issue-8773-harness-module-internal-carriers.test.ts` each had a row
that was red on main: the inliner had copied the profiled read into its callers, and a hand-made module still used the
instructions from before #8446. Both rows are repaired.
