---
id: 9970
title: "Filter shared global key lists once per IR analysis"
status: done
created: 2026-12-27
completed: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [9730, 8897]
---

# Filter shared global key lists once per IR analysis

A compiler probe of stylelint 17.14.1 on `eb07acfabd11e` saw the same
52,837 program names at 8,566 computed access sites. One pass in
`namesBesideGlobalObject` performed 452,601,742 membership tests for 51
result names. The same scanner receives a shared list of function names
from the script-function property analysis.

## Implementation Plan

- Change [the global name scan](../../src/ir/realm/global-names-by-key.ts)
  to reuse each readonly key list's eligible names within a single call.
  Keep the scan and its existing callers shared. Discard the repeated
  filtering and set writes. Do not retain node-specific keys across scans.
- An empty or non-global receiver list must never consume the names.
  Keep first-match insertion order, distinct lists and eligibility sets.
  Test those properties and bound the number of membership checks in
  [the regression tests](../../tests/issue-9970-global-key-scan.test.ts).
- Compare complete published package entry profiles and the existing
  global-object controls. Record the observed phases separately from a
  successful compile and engine validation.

## Evidence on 2026-12-27

On Node 25.9.0, instrumented probes used the complete pinned entries,
the catalog's standalone IR options and its 12 GiB heap limit. These were
bounded profiles of the beginning of compilation on `eb07acfabd11e`.
The membership predicate alone accounted for the following exclusive
samples. Startup, resolution and parsing are included in each denominator.

| Published entry | Probe limit | Predicate samples / recorded samples |
| --- | ---: | ---: |
| stylelint 17.14.1, `lib/index.mjs` | 100 s | 5,537 / 22,951 |
| jsdom 30.0.1, `lib/api.js` | 85 s | 4,032 / 17,708 |

In the stylelint pass above, filtering the shared list once takes 52,837
checks. The old pass took 19.89 seconds including the traversal. Neither
probe ran to completion. The profiles alone do not establish that either
entry now fits the 900-second catalog budget.

The weak map is local to one invocation. Empty lists and sites with no
receiver need no filtering. An unsuccessful receiver test leaves the
filtered candidates for later sites. A successful one contributes them
in order and leaves the empty list, since adding them again cannot change
the result. The next invocation starts fresh, even with the same rule.

- [The scan controls](../../tests/issue-9970-global-key-scan.test.ts)
  check 128 non-global then 128 global uses, insertion order, a second
  eligibility set and an all-nonglobal case. Together with
  [#9730](../../tests/issue-9730-global-object-in-parameters.test.ts),
  [#9575](../../tests/issue-9575-global-object-from-a-function.test.ts)
  and [#9603](../../tests/issue-9603-global-object-enumerable-own-keys.test.ts),
  35/35 tests passed. Typecheck, Biome and Prettier passed.
- A separate comparison used 64 generated scripts plus four source files
  from those packages, two rule combinations and four eligibility sets.
  All 544 ordered results matched the base. The number of membership
  checks fell from 380,324 to 17,180 in this small comparison.
- An additional Prepared script accessed built-ins through a computed
  key on a parameter, a local object and the global object, then looked
  up a function in `Object.values(this)`. On each target the base and
  candidate modules were byte-identical, validated and ran successfully
  (182,043 bytes WasmGC, 286,824 bytes linear). Full test262 was not run.
