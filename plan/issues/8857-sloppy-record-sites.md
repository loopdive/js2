---
id: 8857
title: "Prepared path: sloppy constructors allocate compact records, and a named site remembers the shape it read"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-24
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
| `record-site-access.ts` | new: the pass that finds the sites and gives each its cache |
| `record-site-code.ts` | new: the code in place. A named read or write first tries the slots that the constructors of the module give the key (one key comparison), then the cache of the site, then the original call |
| `record-site-cache.ts` | new: what a site remembers. For a record: its shape, and the slot of an own key or the live cell of an inherited one, with the identity and insertion count of each prototype passed on the way (at most two). For an object in a module variable (`Direction.FORWARD`, `Strength.weaker`, a script variable): the object and its own cell |
| `record-prototype-lookup.ts` | new: "guard a prototype, then look for the key in it", for the caches and for shadowing. The guard is `guardOrdinaryObject` of `fresh-ordinary-record-body.ts`, now exported |
| `global-locals.ts` | new: which locals hold a global, proved by dominance or as a hint |
| `compact-record-sites.ts` | the prologue check folds into `savedReceiver`. In a module with site caches any constructor of at most `RECORD_WIDTH` fixed fields qualifies, also with fewer than three, and one that is no module variable. The placeholder of a binding that a closure reads first no longer hides its constructor |
| `native-realm.ts` | without receiver layouts a module needs no three-field initializer for records (below) |
| `record-shadowing.ts` | new: an assignment that shadows an inherited data property appends to the record (`node.left = x` with `Node.prototype.left = null`) instead of leaving it |
| `compact-records.ts` | a grouped copy (`this.a = this.b`) leaves a record as it is |
| `src/ir/program/dynamic-member-access.ts` | a named read of a value that is an object or a function (`this` of sloppy code) is one Get. It was the same Get twice, behind a test of the kind |

Why a hit is right: a shape fixes the own keys, and a deletion, an accessor, an attribute change and a freeze all turn the
record into an ordinary object, which has the empty shape (never cached). A cell keeps its identity while the property is
live; deletion and conversion to an accessor clear its value, so only a null value needs a look at the flags. An intermediate prototype can only
start to shadow the key through an insertion or another parent, and both are compared.

Which modules hold records: without receiver layouts, those with `new` and a named read of any value (not only of
`this`), and either an initializer of three fields in a row or a constructor in a module variable that writes two fields
or more. A module whose only constructors have one field (an error class, as in the test262 harness) gets none. Nor does
one whose small constructors are all local to functions, unless one of them writes three fields.

A site that fails to fill 32 times in a row stops trying. A fill that succeeds has no limit: it answers the read itself,
and three shapes that alternate at one site are faster than ordinary objects (below).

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

Since PR 8296 `Object.setPrototypeOf` and `Reflect.setPrototypeOf` work on this path, and a row exchanges the prototype of
an object, of a prototype on the way to the holder, and back. An assignment to `__proto__` still ends at the abort.

Next: site caches in modules with receiver layouts, arrays at named sites (`length`, 18,000 of deltablue's reads), and
writes at slots that no constructor names.

## Review (2026-12-23)

A review with fresh context: correctness met, quality not met. Measured after merging main `5bbb7fae62`; "before" is that
merge, `45a7c53397`.

| Finding | Answer |
|---|---|
| The guard for an ordinary prototype exists three times | Fixed: one exported `guardOrdinaryObject`; `ownOnPrototype` is the step that caches and shadowing share |
| Inherited reads that no cache can hold got slower | Fixed: a site gives up after 32 failures in a row. See the table; what is left is not the cache |
| The plan claims any small constructor, but the realm wanted a three-field initializer | Fixed: condition lifted, with the bounds above |
| False comments, and a test that did not isolate its reason | Fixed: the String object and the seed are gone, `fillSite` says what it does to a prototype, three rows differ in one point each |
| `specializeRecordSites` is 170 lines with nested builders | Fixed: builders in `record-site-code.ts`, the blocks have names, and each branch lists the levels it leaves |
| Redundant bits in `shadowsData` | It uses `maskOwnDataEntryFlags` like every other reader. The tombstone bit is redundant, as `findOwn` never answers one; that an accessor is never flagged writable was not proved, so its bit stays |
| `follows` and the second-write check are untested | Fixed: `tests/issue-8857-global-locals.test.ts`, 15 cases. Without `follows` 6 fail, without the second-write check 3 |
| `sameChain` compares parents without a test | Fixed: the row with `setPrototypeOf` |
| Size of small modules | Recorded below. A module without a site of a module variable leaves out `__fill_owner_site` |

Micro programs, 20,000 reads per run, CPU time in µs, minimum of 3 to 5 alternating processes, box shared:

| Program | Main | Before | Now |
|---|--:|--:|--:|
| holder five prototypes up, read through a module variable | 759 or 1,150 | 1,345 | 1,112 |
| three shapes alternate, inherited value | 1,423 | 1,097 | 1,103 |
| three shapes alternate, own value at three slots | 1,005 | 833 | 830 |
| `p = p.add(d)`, a `Point` class with two fields, no other constructor | 3,084 | main's code | 1,175 |

Main's first row has two modes, by process. 1,112 is also what the site takes when it never tries to fill. My reading, not
proved: V8 sometimes inlines main's generic Get into the loop, and never the longer one of a module with records.

Module size in bytes, script goal, no optimizer:

| Program | Main | Now |
|---|--:|--:|
| one constructor with one field | 36,949 | 36,975 |
| two fields | 37,079 | 45,734 |
| three fields | 37,690 | 47,280 |

About 2.2 KB of the 9 KB are the functions of the caches. The rest is the record support of #7983 (transitions,
materializer, and the record arms of Get and Set).

## Merge with main `685d94bc61` (2026-12-24)

- `compact-records.ts`: main's only change there is of the hash index for Map and Set (#8482, PR 8693). An ordinary object
  may now have more fields than the six fixed ones. Nothing here duplicates it, and records keep both changes.
- `dynamic-member-access.ts`: the single Get of `this` keeps out V8's own keys of Error (#8827), as main's single Get does.
  An integer key takes main's index operation (#8552) before it gets there.
- `tests/issue-7983-compact-records.test.ts`: main's two variants, with the read counts of this change. Its last case failed
  on main too: `mixed` is now copied to its callers, so no site has 259 calls. It now trains on objects from an array,
  which no site cache answers.
- `tests/issue-8012-prepared-closure-origin.test.ts` replays the planner as in a module with receiver layouts. Without
  them a constructor of unknown origin also gets a record, so its rows no longer held.
- New row: an array in a module variable, whose elements leave the dense storage (#8536), and an array as a prototype.
- An assignment to `__proto__` still ends at the abort on main, so no row tests one against the caches.

### raytrace, which compiles on this main

The merge alone made raytrace slower: 90.3 ms against main's 62.7 ms per run. A constructor of `Class.create` reads
`this.initialize` before its object has a field. Such an object has the empty shape, which a record also got when it became
an ordinary object, so no site remembered it. The site gave up, and the generic Get turned every new object into an
ordinary one. A record that became an ordinary object now has a shape of its own (`leftShape`), and sites remember the
empty one: 53.1 ms (CPU time, three variants alternating in one process, minimum of 10, box at load 28). A row covers it.
