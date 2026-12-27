---
id: 10128
title: Restore the marked package entry and check its HTML output on the IR path
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
sprint: current
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [3715, 3716, 3995]
---

## Reproduction

The marked artifact of [run 52113716971](https://github.com/loopdive/js2/actions/runs/52113716971)
on 355fd64f3f records a failed entry even though 30 selected tests and both benchmark lanes
succeed. Removing the older default path exposed an earlier rejection of options,
setOptions and use. These three return functions. The old successful module on f723a4f
did not export them either. The pinned marked 18.0.2 entry is unchanged.

## Correction

Ask for the standalone IR data exports explicitly, with the bridge used to exchange text.
Keep the entire ESM source and all diagnostics. Separate omitted export warnings from
other diagnostics. Fail the regression test if any of the seven existing callable exports
disappears or any HTML output differs from Node. The compile, validation, eight fixtures,
upstream suite and two benchmark outcomes remain separate.

The website also linked four outdated claims under open issues. The evolving array
diagnostic in #3715 is independent of this entry. The original cases for #3749 and
#3750 are closed, and #3672 records that the old ESLint heap failure did not reproduce.
Keep the current measurements and their diagnostics on each card. This does not claim
that the ESLint API workload runs on main.

## Evidence

- On Node 25.9.0 the old options reproduced the three rejections. With the new options
  the full binary validates at 1,269,475 bytes and names eleven omitted exports.
  The previous successful binary measured 1,846,945 bytes on f723a4f.
- DOGFOOD_MARKED=1 passed both tests in `tests/dogfood/marked.test.ts`. All eight
  complete rendered strings match Node.
- The focused generator with --only marked --no-write passed 30/30 upstream tests and
  checked the optimized dynamic and static lanes against Node, nine pairs per lane.
  The checksums were 75 and 46. No timing or site artifacts were committed.
- The original clsx and cookie regressions in the #9516 suite passed on this branch.

Test262-Editions: default
