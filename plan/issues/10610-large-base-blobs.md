---
id: 10610
title: Read large Git blobs when checking source budgets
status: done
completed: 2026-12-30
assignee: ttraenkler/codex-astra-base-blob
created: 2026-12-30
sprint: current
priority: high
horizon: s
feasibility: easy
task_type: infrastructure
area: ci
goal: maintainability
related: [3131, 10301]
---

## Problem

On 2026-12-30 the isexe merge preview against 05c011eb7c failed the
line budget for the generated Node library. Both versions had 2,153
lines. Reading the 3,265,657-byte base through Git exceeded Node's
1 MiB default buffer. `baseBlob` returned the same value it would
return for a new file, so the gate compared against zero lines.

## Implementation Plan

Use the shared Git reader in `scripts/lib/change-scope.mjs` with a
64 MiB limit, as in `scripts/lib/open-pr-files.mjs`. Propagate buffer
overflow from `baseBlob`. Keep the existing behavior for absent paths.
Check a large file byte for byte and run the actual line budget against
an edit that keeps the line count and one that increases it.

## Result

The reader returned all 3,265,657 bytes from the base. In a temporary
repository the old gate rejected both a replacement at 1,501 lines
and an extra line. The updated gate accepted the replacement and
reported the growth from 1,501 to 1,502 lines. No budget or baseline
changed.
