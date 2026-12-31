---
id: 10687
title: Avoid sorting names for an empty list of own symbols
status: in-progress
created: 2026-12-31
updated: 2026-12-31
priority: medium
horizon: s
feasibility: high
task_type: performance
area: backend
goal: performance
related: [8469, 8644, 8902, 9441, 10078]
assignee: ttraenkler/codex-astra-symbols
---

## Implementation Plan

Move the construction of own key lists out of the array definition
module. Reuse plain object admission, the live entry scan and the
existing symbol guard. Leave all ordered walks and partial receiver
checks intact. Return the new result array when the scan proves that
there are no own symbols. Do not retain assumptions across calls.

Check fresh results, non-enumerable properties, accessors, inherited
symbols, deletion, reinsertion and receivers that need the full walk.
Verify that the shared key list builder has one path for all general
walks and no new helpers for non-symbol requests. Compare the full
package program and peak memory with and without the change.

## Verification

On 2026-12-31 the ordered-key counter on c3ff185da4 recorded 865
comparisons for 128 descending index names after the last Symbol
was removed. The new path makes none. Reflect.ownKeys on the same
shape still performs the ordered walk. A live Symbol can cost a
partial scan before that walk. There is no cached verdict.

The focused checks cover 302 tests in 13 files. The original base
already returns typed array indices and lists the three immutable
ArrayBuffer members. Compare the indices with the host. Require
the new members in the catalog and check their behavior separately
in #9725 when the comparison engine lacks them.

With the old 32 MiB threshold fewer temporary keys can leave a
function short of the collection check. This raised peak resident
memory on the Lodash program from 52.8 to 89.6 MiB. Check at 16 MiB
on nonrecursive returns, as for collection size reads. Keep the
work estimate and the checks on recursion and survivors. Across
four separate runs the native peak fell from 52.8 to 47.7 MiB.
Linear memory after two calls went from 83.4 to 62.4 MiB.

In eight pairs with the direct collection size reader already
enabled, the second run of Lodash took 535 instead of 542.5 ms
natively, 559 instead of 575 ms with linear memory and 1092
instead of 1128 ms with managed memory. Against c3ff185da4 alone
the native median stayed at 556 ms. No general speedup is implied.

Keep this change under review. In four pairs on c3ff185da4 the
managed output for Zod was slower in all four (1308 to 1335 ms).
The linear output for React was slower in all four (597.5 to
603.5 ms). The combined run with the direct collection size
reader reversed the result for managed Zod (1322.5 to 1307.5 ms).
Verify both controls on the integrated branch before release.
