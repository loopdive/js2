---
id: 10234
title: Keep npm report promotion independent of the optional TypeScript checker
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ci
goal: npm-library-support
related: [9981, 10033]
---

## Reproduction

The [fast](https://github.com/loopdive/js2/actions/runs/52185196856/job/161405978916)
and [slow](https://github.com/loopdive/js2/actions/runs/52185196856/job/161387322587)
promotion jobs failed before assembly. On 19fa5468831b, both tests of plain
Node failed under Node 25.9.0. The edition classifier imports
`typescript-names.ts`, whose optional checker helpers now import
`typescript-package.js`. Only the TypeScript source of that wrapper exists
in the checkout.

## Implementation Plan

- Import the shared parser directly in `scripts/lib/es-edition.mjs`, cutting
  out the checker wrapper. Keep the edition rules and workflow unchanged.
- Have `tests/es-edition-plain-node-import.test.ts` exercise a classification
  and retain the CLI usage check. Compare classifications with the original
  under tsx and run the real merger on isolated copies of the CI reports.
  Verify package counts, stale rows and dashboard copies.

## Verification

All 55 checks passed across the plain Node, classifier, partial aggregation
and history retention suites. Under Node 25.9.0, classifying all 60 matching
`(-suite|harness)\.mjs$` sources in `tests/dogfood` produced byte-identical
JSON with the old import under tsx and the new one under plain Node.

The CLI rejected the 23 partials from run 52185196856 at a different
revision. In an isolated copy at their original revision cb4fa08f81, the
same CLI with the fixed import combined them into 24 rows. Only TypeScript
was stale. The artifact checker passed and each public file matched its
corresponding benchmark file byte for byte. No generated reports changed
in the working tree.
