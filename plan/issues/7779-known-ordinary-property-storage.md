---
id: 7779
title: "Read properties from known ordinary storage without reclassifying the receiver"
status: done
completed: 2026-12-04
sprint: current
created: 2026-12-04
updated: 2026-12-04
priority: high
task_type: implementation
area: runtime
goal: ir-full-coverage
related: [7354, 7609, 7778]
assignee: "ttraenkler/codex"
---

# Read from known ordinary storage

## Implementation Plan

The standalone Acorn integration based on main at `53b8df2169fa` plus the early builtin classification from PR #7816 spent 1,877 of 15,216 CPU samples in the realm's own-property lookup. Its callers already identified the current ordinary object or resolved a function's property bag. The realm's own lookup resolves that storage a second time even when the object has a complete ordinary descriptor table.

Change `findInStorage` to take an already-evaluated storage local and consult the supplied ordinary lookup directly on unmarked objects. Where the realm models an object only by identity, keep the full existing lookup for that marked storage so the catalog still decides what a miss means. Use the same helper in prototype traversal and in the receiver part of a write. Test whether classifying the ordinary cursor before testing function identity adds an independent benefit.

Keep receiver evaluation, initialization, descriptor identity, accessors, virtual string indices and the exception on unknown identity-only properties intact. Compare an actual Acorn self-parse with the same compiler and dependencies, replay the full corpus and compare a paired standalone required-IR Test262 cohort.

## Verification

The source integration on main `53b8df2169fa` with the pending Acorn dependencies retained the same 21 of 23 exact reference syntax trees, the same two failure sites and zero imports. The raw candidate module grew by 112 bytes (7,059,393 to 7,059,505). The compiler emitted zero abort bodies in both builds.

On the earlier 19-of-23 integration, a controlled emitted-Wasm experiment isolated the two changes. Median warm self-parse time fell from 552 to 511 ms with the direct storage lookup, then to 479 ms with the ordinary-first order. In reverse order the measurements were 575, 499 and 469 ms. The PR records the source-build comparison separately.

Four focused fixture files produced identical results on clean main and the candidate (40 passed and two pre-existing failures). Three representative programs also produced identical binaries on each of the JS-environment and direct standalone paths. Type checking and the source-size and function-size gates passed.
