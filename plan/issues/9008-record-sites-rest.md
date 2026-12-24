---
id: 9008
title: "Prepared path: records for every constructor, one shared function behind the record sites, and a limit on failed fills"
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
- The code is large. Each site holds its tests, what follows a miss, and an object of its own: 117 KB of richards' 332 KB.

## Implementation Plan

| Module | Change |
|---|---|
| `compact-record-storage.ts`, `compact-record-shapes.ts`, `compact-records.ts` | a record that became an ordinary object gets a shape of its own, `leftShape`. Sites remember the empty shape like any other |
| `compact-record-sites.ts` | without `mostlyKnown`: in a module with site caches every unknown constructor and every known one of at most `RECORD_WIDTH` fields allocates records. The placeholder of a binding that a closure reads first no longer hides its constructor |
| `native-realm.ts`, `compact-records.ts` | a module without receiver layouts needs no initializer of three fields, only one known constructor of two (`MIN_KNOWN_FIELDS`) |
| `record-site-cache.ts` | a site stops trying after 32 failures in a row. `missedRead` is what follows a miss, one function for all sites of a kind. `namedRead` is the code in place |
| `record-site-access.ts` | keeps the search for sites. Top-level code outside of loops runs once, so its reads share one site and call `missedRead` |

Why a shared site is right: `missedRead` fills the site before each answer, so nothing that another key left there is read.

Acceptance: every row of `tests/issue-8857-sloppy-record-sites.test.ts` agrees with node; richards is not slower than on main;
raytrace is faster; programs without a constructor call keep their bytes. Code quality: one design, main's modules, no
second copy of the test for a record.

@@RESULT@@
