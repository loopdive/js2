---
id: 9998
title: "Drop the unelided checker before compiling replacement sources"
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
related: [7354, 9218, 9994]
---

# Drop the unelided checker before compiling replacement sources

When a source transform changes a linked graph, the old checker and
entry tree can stay live on the calling stack until emission. Scope
linking, deferral and elision together. Keep the existing checker only
for unchanged files. Preserve the order of language checks and the
source graph used for diagnostics, supplied texts and fallbacks.

Verify graph identity at the handoff for changed and unchanged sources.
Measure the lifetime of the obsolete tree separately from that of the
active checker, which is still needed for the final presentation.

The regression is in `tests/issue-9998-release-elided-graph.test.ts`.

## Verification

On be71ba27777f with this change, the type check and both new handoff tests passed. The wider run passed 155/173 tests across five suites. All 18 failures matched the test names and assertions on the unchanged compiler in the two affected suites (100/118 passing): 17 expectations of refusal in #7354 and the deferred import cycle expecting a TypeError in #9336. No expectations were changed. The preparation and realm suites passed 30/30 and 23/23.

In a separate 33-file library-backed fixture the retained superseded trees at the handoff fell from 34 to zero, with the heap after collection going from 188,042,344 to 179,946,872 bytes. Peak RSS rose from 460,528 to 480,000 KiB. Six handoff comparisons matched. This measures lifetime at the boundary, not peak memory or complete package compilation.
