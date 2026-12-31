---
id: 9932
title: "Document the compiler and review the implementation end to end"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: docs
area: docs
goal: ir-full-coverage
---

# Document the compiler and review the implementation end to end

A reader should be able to run a small program, trace it through the
compiler and identify which guarantees apply to each target. Keep the
maintenance assessment independent of the getting-started instructions.

## Implementation Plan

- Inventory the tracked READMEs and documentation. Verify active guidance
  against the public entry points, CLI and implementation. Preserve historical
  decisions and release notes as dated records. Link the main README to a
  worked guide and reuse authoritative references for changing option lists.
- Review a pinned main revision independently, including frontend semantics,
  IR invariants, generated code, runtime boundaries, resource controls,
  performance evidence, readability, maintainability, tests and CI.
  Put findings, mitigation options and regression checks in
  `docs/reviews/compiler-engineering-review.md`. Distinguish reproduced
  failures from design risks and document what was sampled.
- Run the guide example on both backends. Check changed references, affected
  documentation tests and the strongest findings independently. Reject
  claims that cannot be traced to source, an observable result or a stated
  limitation. Do not mix compiler fixes into the documentation changes.

## Results

The [compiler tour](../../docs/compiler.md) runs one source file on both
backends and maps each step to source. The [engineering review](../../docs/reviews/compiler-engineering-review.md)
records the inventory, seven findings, controls, defensive design assessment
and repair priorities for 69bdfd2016d41. Manual source inspection was selective.
No compiler changes are part of this issue.

- Inventoried 128 README and documentation paths. Updated 15 READMEs and
  corrected the public guides, architecture notes and matching web pages.
  Preserved historical material and the generated conformance numbers.
- Checked 502 local links across 135 documentation files and all 113 pinned
  source ranges in the review. The examples on Node 25.9.0 returned 5.5 on
  both backends. Built the package and ran its loader on the array and object
  example. Replayed both JavaScript reproductions directly from the report.
- 35 focused checks passed across the getting-started, conformance, CLI help,
  default routing and two-backend suites. Conformance sync found no drift.
  The broader CLI and routing suites still have two and four failing assertions,
  respectively, plus a worker timeout. The review describes their scope.
  The older Acorn comparison produced no matching trees on two small inputs.
  The example now documents the observed mismatch.
- Independent review caught an incorrect release assumption, a stale corpus
  path, a distinction between builds and invocations, and reproducibility gaps.
  Corrected the examples and received a passing follow-up review.
