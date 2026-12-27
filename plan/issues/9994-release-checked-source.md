---
id: 9994
title: "Release the first checker graph before preparing a whole program"
status: done
created: 2026-12-27
sprint: current
priority: high
reasoning_effort: medium
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [9967, 9824, 9263]
---

# Release the first checker graph before preparing a whole program

The npm entry checks reach the V8 heap limit on large programs. The IR entry
point checks and rewrites TypeScript before Prepared analyzes the resulting
JavaScript. Keeping the checker alive across the second analysis retains two
graphs. Large inputs include the TypeScript compiler itself, both alone and
as a dependency of Stylelint.

Finish checker work in its own scope. Pass text, source mappings, image choice,
warnings, declarations and source coordinates across the boundary. Preserve
diagnostic order, independent diagnostic records for the two targets, and
the ability to compile with a prebuilt library image. Reject invalid syntax
before entering Prepared.

Check the actual handoff and both targets. Measure collection separately from
peak process memory. A lower retained heap alone cannot establish that an npm
entry now fits.

## Verification

The full type check and 127 tests in five suites passed on be71ba27777f with this change. The new tests in `tests/issue-9994-release-checked-source.test.ts` observe real calls to Prepared and the optimizer, check a single shared compile, the original warning order, independent diagnostic objects and refusal before preparation.

In a separate experiment that stops at the Prepared boundary, a synthetic graph of 55 sources and 1,890 functions kept 55 first-pass trees alive on the parent and none with this change after forced GC. Eight diagnostic and input controls had the same digest. Retained heap at the boundary fell from 355,454,544 to 339,176,400 bytes. Peak RSS instead went from 607,280 to 627,296 KiB. No peak memory or speed improvement is inferred for full packages.
