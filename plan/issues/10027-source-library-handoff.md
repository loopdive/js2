---
id: 10027
title: "Let the first checker go when source libraries require a fresh analysis"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
language_feature: modules, libraries
goal: npm-library-support
horizon: s
sprint: current
related: [9998, 9994, 9942]
---

# Release the superseded graph on a source library join

On 45efe8da71a1 a generated 84,880-byte module using Intl.Collator retained
the original checker and entry at IR handoff alongside the newly checked
library graph. Keeping the handoff checker alive after the call released
13,048,184 heap bytes. The plain control used the original checker and
entry. These are isolated observations, not a package speed estimate.

## Implementation Plan

Separate library selection from the compile that consumes that selection
in test262-prepared-entry.ts. Reuse the same console trial, image selection,
dynamic code and fallback logic. The library supply for Intl currently
keeps a closure over the checker. Carry the selected text across the
boundary when a source join is inevitable and release the selection frame
before starting that analysis. Keep the checker for the no-library and
image paths. Preserve the original fallback when a written form fails.

Acceptance requires identical source graph, order, options and fallback
behavior, one implementation of the library retry sequence, and collection
of the superseded checker at the handoff. Measure separately from actual
entry compilation and test the unchanged case.

## Results

On bde7709b8bad the additional heap at the injected pipeline boundary
fell from 44,408,816 to 31,823,240 bytes on the same Intl input. The first
checker and entry both disappear before the pipeline starts. The module
without a library retains its original checker and entry and used 37,688
more bytes at that point. These measurements stop before lowering.

Adversarial review found the first version retained the checker if the
executable offered an unused compiled library. The final version detaches
only the compiler-created Intl supply by identity. An unused Temporal
supply now also permits collection. The written-form retry keeps only
the original graph it still needs. Both compilation choices share one
source selector. Tests cover the console trial and the large exported
program that retries without inspection.
