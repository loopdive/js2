---
id: 10244
title: Add the weekly npm download leaders to the compatibility report
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: testing
goal: npm-library-support
related: [10067, 10234]
---

## Scope

Rank the first 550 projects from the [pinned npm-high-impact list](https://github.com/wooorm/npm-high-impact/blob/caacc114e0b10c566f458bd34812f8a45da8d5db/lib/top-download.js)
together with the dashboard cohort and LinkeDOM. The [npm download counts](https://github.com/npm/registry/blob/main/docs/download-counts.md)
cover December 20 through 26, 2026 inclusive. All 561 distinct candidates
returned counts. The snapshot ranks this candidate set and does not claim
to enumerate the entire registry.

The first 54 places include TypeScript, already covered, and three
declaration packages. Keep those rows and add 50 new runtime packages.
This issue covers measurement integration. Reaching parity with Node on
each workload remains separate compiler work.

## Implementation Plan

- Pin the package versions, lock transitive dependencies and record the
  public import entries. Keep installation out of matrix planning. Use
  a numeric artifact name so scoped packages stay in one path component.
- Measure entry compilation separately from two Prepared standalone drivers.
  Run the same public operation in Node. Compare three inputs individually
  before timing the dynamic driver. Preserve any failure or missing result.
- Show differential API comparisons separately from upstream suite results.
  Typecheck a consumer of each declarations package against the locked
  installation and exclude these rows from runtime denominators.

## Verification

Run the report with `--only ms --no-write --partial-output .tmp/ms.json`.
Both lanes produced measurements and the compiled dynamic driver matched
Node for all three inputs. All 100 generated drivers ran under Node for
200 matching observations. These observations check driver generation,
not Wasm compatibility. The full matrix measures each package on refresh.

After integrating LinkeDOM, the matrix contains 75 runtime packages and
three type consumers. A local runtime-seeded parseHTML run on 43ef990e
matched Node (54). Prepared compilation took 122.11 s and optimization
62.22 s under load. Use the existing large-package limit for LinkeDOM
so the 120 s child limit cannot discard a working measurement that takes
this long. The separate entry and upstream suite checks keep their budgets.
