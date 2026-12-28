---
id: 10277
title: Match observed Function parameters built with a template substitution
status: done
completed: 2026-12-28
created: 2026-12-28
priority: high
reasoning_effort: medium
feasibility: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [10041, 10244, 10269]
---

## Reproduction

[The Ajv partial](https://github.com/loopdive/js2/actions/runs/52206608056/artifacts/18018917203)
on 54cb14dc records WebAssembly exceptions at both checksums. A local
dynamic control on ba8f8b59 without observations produced the same raw
size (2,711,728 bytes) and threw on all three inputs. The first exception
was in compileSchema. Ajv logged the exact first generated validator
before rethrowing.

The pinned Ajv 8.21.0 driver uses a new validator for each call. Its
Function site passes two parameter names as template substitutions.
The native runs for all three inputs produced identical lists of four
argument vectors. The previous matcher admitted none even with observations.

## Implementation Plan

- Enable the existing isolated Function profile for Ajv's original driver.
  Preserve the schema, inputs, import, native reference and benchmark name.
- Separate parameter matching from the site checks. Allow a bare template
  substitution as a possible string parameter. Keep literal filtering,
  scope checks, profile limits and the existing run-time checks of the
  constructor and every evaluated argument. Keep ordinary fallback.
- Exercise mismatches, effects and a replaced constructor on both backends
  in `tests/issue-10277-observed-template-parameters.test.ts`.
- Preserve the original order of the bounded samples in
  `src/ir/eval/function-site-texts.ts`. Share their provenance with
  `src/ir/eval/literal-dynamic-code.ts` so pairing and verification
  replay the same candidates. With observations x then y, a site
  accepting only y followed by a template accepting both must keep
  the two groups [y] and [x, y]. Reuse the existing profile limits
  and keep inferred texts out of the replay.

## Verification

On 2026-12-28 the focused tests passed alongside the observed Function
and npm popular package suites (19 tests). On Node 25.9.0, run
`scripts/generate-npm-compat-report.mjs` with `node --import tsx`,
`--only ajv --perf-only --no-write --lane-budget-ms 120000` and each
of `--lane standalone-static` and `--lane standalone-dynamic`.
The two drivers were byte-identical to their sources on 54cb14dc.
Both completed nine rounds at O1 without host imports. Static checksum
0 and dynamic checksum 1 matched Node. The separate API results for
a, abc and longer were 0, 1 and 1, all matching. A local 880 MB heap
was insufficient, and the successful runs used a 2 GB limit.

The static and dynamic artifacts measured 2,584,041 and 2,584,323 bytes.
Both are 319,967 bytes larger than their failing O1 counterparts in CI.
This check covers the stated schema and inputs only. No package-entry
options or published scores changed.

Review on 6bfd5d51 reproduced a second failure. Discovery returned
`[y, x, y]` for the two overlapping sites above. Pairing returned
`[y, y, x]` and verification rejected `<function:1>.js`. With sample
indices, both stages preserve the original groups. All 20 focused tests
in the three suites passed on Node 25.9.0. Replaying the saved static
and dynamic Ajv inputs through discovery, pairing and verification
preserved all four argument vectors per lane in order. This last check
did not rebuild the packages.

An in-process caller can supply a sparse argument array even though
JSON profiles contain no holes. On e3265ad8 a missing first parameter
skipped both the string check and its runtime guard. A two-name probe
returned 201 for both calls instead of Node's 101 and 201 on both
backends, even when valid candidates followed. Copy each argument once
at profile ingestion and reject an absent or non-string slot. The
declaration and guards now use the same dense snapshot.

The probe now returns 101 and 201 on both targets when both names are
supplied. With only one name the other call reaches the ordinary
no-provider failure. With only the sparse input both calls reach it.
The 21 focused tests passed. An independent review checked 192 replay
combinations, 36 malformed profiles and an argument getter read once.
