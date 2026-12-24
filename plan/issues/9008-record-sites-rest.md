---
id: 9008
title: "Prepared path: records for every constructor, smaller code at record sites, and a limit on failed fills"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [7354, 7983, 8857, 8871]
---

# #9008: the rest of the record sites

## Problem

PR 8830 brought an early version of #8857 to main. Four things are missing there:

- In Octane's raytrace most objects come from one unknown constructor (`Class.create()`), which reads `this.initialize` before
  it writes a field. An object without a field had the same shape as a record that became an ordinary object, so no site
  could remember it. Records made raytrace slower, and main got a rule against them (`mostlyKnown`): no records where fewer
  than half of the `new` sites name a known constructor.
- A module whose constructors write two fields holds no records.
- A site that can never remember its receiver tries again at each read.
- The code is large: 332 KB for richards, 418 KB for deltablue. Each site holds its tests, what follows a miss, and an
  object of its own.

## Implementation Plan

| Module | Change |
|---|---|
| `compact-record-storage.ts`, `compact-record-shapes.ts`, `compact-records.ts` | a record that became an ordinary object gets a shape of its own, `leftShape`. Sites remember the empty shape like any other |
| `compact-record-sites.ts` | without `mostlyKnown`: in a module with site caches every unknown constructor and every known one of at most `RECORD_WIDTH` fields allocates records. The placeholder of a binding that a closure reads first no longer hides its constructor |
| `native-realm.ts`, `compact-records.ts` | a module without receiver layouts needs no initializer of three fields, only one known constructor of two (`MIN_KNOWN_FIELDS`) |
| `record-site-cache.ts` | a site stops trying after 32 failures in a row. `recordRead` and `ownerRead` are the whole code in place. `missedOwnerRead` is new: one function per kind of read, behind the sites whose receiver is a module variable |
| `record-site-access.ts` | keeps only the search for sites and the choice between the two reads |

Why only module variables share their code: their object seldom changes, so the site needs one test in place, the identity
of the object. At every other site several shapes meet, and a call for each miss is measurable (below).

Acceptance: every row of `tests/issue-8857-sloppy-record-sites.test.ts` agrees with node; richards is not slower than on main;
raytrace is faster; programs without a constructor call keep their bytes. Code quality: one design, main's modules, no
second copy of the test for a record.

## Result

Base: main `d85e64513b`. CPU time per run, node 22.24, shared box with a load of 8 to 14 (2026-12-24). The variants alternate
inside one process, 4 to 8 processes, order reversed in every other one. "Ratio" is the median over the processes of the ratio
of medians. The base against a copy of itself gives 1.006 for richards, 0.997 for deltablue and 1.004 for raytrace.

| Bench | Main, min ms | This change, min ms | Ratio | Ratio, O4 | Bytes | Bytes, O4 |
|---|--:|--:|--:|--:|--:|--:|
| richards | 1.325 | 1.284 | 0.986 | 0.986 | 331,915 → 308,633 | 276,561 → 256,509 |
| deltablue | 2.321 | 2.414 | 0.991 | 0.971 | 417,849 → 380,447 | 354,170 → 321,836 |
| raytrace | 51.7 | 43.1 | 0.850 | 0.880 | 256,849 → 438,630 | 210,839 → 370,705 |
| splay | not measurable | | | | 290,627 → 275,066 | 239,779 → 226,185 |
| crypto | same bytes | | | | 422,809 | |

splay: the base against a copy of itself gives 0.56 to 1.26, by the garbage collector's timing.

Each item alone:

| Item | Effect |
|---|---|
| `leftShape` with the rule still there | nothing: the rule keeps raytrace on ordinary objects, and no other bench changes |
| `leftShape` without the rule | raytrace 51.9 → 44.2 ms (minimum of 8 processes). The rule has no use left and is gone |
| records from two fields on | `p = p.add(d)` with a two-field `Point` and no other constructor: 2.87 → 1.38 ms for 20,000 rounds. 60,784 → 72,352 bytes |
| at most 32 failures in a row | a value five prototypes up, 20,000 reads: 1.29 ms without the limit, 1.03 to 1.09 ms with it, 1.24 ms on main. No bench changes |
| shared code behind module variables | richards 7 %, deltablue 9 %, splay 5 % smaller than main, no loss of time |

Tried and left out:

| Variant | Bytes, richards | Why not |
|---|--:|---|
| the whole read of every site in one function | 250,203 | deltablue 1.17 of main |
| one function behind every miss | 293,348 | richards 1.02 to 1.03 of main (control 1.003): 3,550 of its reads per run miss |
| top-level code shares one site and calls the function | 5 KB less | a second kind of site for 1.6 % |

raytrace grows by 71 %: on main it has no record sites at all, now it has about 900. Its 507 reads that are neither of a
module variable nor of a predicted slot hold some 160 bytes each, and each site has an object of 27 bytes in the module's
globals. The Wasm instruction that creates an object with default fields would save about 20 of them.

- Acorn (`tests/dogfood/acorn-prepared-standalone-corpus.mjs`): 23 of 23 trees, 2 of 2 API cases, the same bytes as main
  (2,410,338), so the self-parse is the same.
- `scripts/prepared-byte-identity.mts --from 0 --to 200`: no difference.

## Independent review (2026-12-24)

By an agent with fresh context, against `ab25506cca` and main `0339183a1d`. No wrong result was found.

| Finding | Smallest program | Answer |
|---|---|---|
| The rows of `tests/issue-8857-sloppy-record-sites.test.ts` say that one site reads before and after a change. The compiler inlines `getX`, `deep` and the others at each call, so most sites read once and remembered nothing. Without the test of the prototype chain in `sameChain` all rows still passed | `function A() {} A.prototype.k = 1; function B() { this.a = 1; } B.prototype = new A(); function g(o) { return o.k; } g(new B()); B.prototype.k = 2; g(new B());` | fixed: the accessors go through `held`, which keeps them out of line, and two reads of new objects frame each exchange of a prototype. Now a missing count test and a missing parent test each fail a row |
| "32 failures in a row" is 16 reads where a module variable holds a record: both fills count | `var o = new P(1, 2); function f() { return o.none; }` | comment corrected; no verdict or bench depends on the number |
| A call site where two shapes alternate fills its cache at each read. Such a program had no records on main if its constructors write two fields | `all[i & 1].m(i)` with `A { x, a }` and `B { b, x }` | accepted: 1.04 to 1.11 of main for a method that adds, 1.13 to 1.17 for one that compares (5 processes, load 8 to 10). With #8878 1.00 to 1.04 and 1.07 to 1.13. `new P(i, 1)` with a read of an absent field takes 0.55, `o.x` of a long-lived object 0.75 |
| A module in which every receiver is known to be an object holds no records: the passes behind property reads need the shared `property-read-base` helper, which such a module does not have | `function P(x, y) { this.x = x; this.y = y; } P.prototype.q = 1; function one(i) { var o = new P(i, 1); return o.x + o.y; }` | not of this change: main has the same limit, for three fields too. Open |

Checked besides, on the branch of #8878, which contains this one: 42 programs by hand (function `prototype`, `name` and
`length`, `arguments`, `RegExp.lastIndex`, `String` objects, the global object, accessors, freeze, seal, deleted and regrown
tables, records as prototypes, up to 40 fields, `Reflect.set` with a receiver, symbols) and 719 random programs that read,
change and read again, against node. The differences are refusals and run-time aborts that main has too: four programs by hand,
seven random ones. The second generator (329 of the 719) finds a program for each of these mutations: no count test and no
parent test in `sameChain`, no prototype test in `readSite`, `emptyShape` in place of `leftShape`.

## On top of PR 8393 (2026-12-24)

CPU time per run (thread time), 2026-12-24, node 22.24, box at load 11 to 18. The base is PR 8393 (`1ac3cbc587`) with main
`6e2e6a5932`. The variants alternate inside one process, 5 processes; "Ratio" is the median of the ratios of medians. The base
against a copy of itself gives 0.996 to 1.026.

| Bench | PR 8393, min / median ms | This change | Ratio | Ratio, O4 | Bytes |
|---|--:|--:|--:|--:|--:|
| richards | 1.08 / 1.79 | 1.12 / 1.80 | 1.017 | 0.958 | 324,747 → 301,465 |
| deltablue | 1.90 / 3.49 | 1.97 / 3.20 | 1.000 | 0.961 | 410,914 → 373,512 |
| raytrace | 50.2 / 81.3 | 41.9 / 69.1 | 0.850 | 0.868 | 248,554 → 429,259 |

crypto keeps its bytes. splay is too noisy to compare (284,060 → 268,499 bytes). The gain in time is raytrace's; the
other two get smaller. PR 8393 keeps its new record passes to modules with receiver layouts, this change concerns those
without, so nothing of it became redundant.

Value numbering now saves a value that is read again with `local.tee` (#9051, on main since 2026-12-24). The search for
the constructors expected the value right before `global.set`, so it found none and small objects got no records. It
now looks through the `local.tee`s; the test "compact records: a constructor of two fields" shows it.
