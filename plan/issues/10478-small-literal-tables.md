---
id: 10478
title: Size small literal tables to their proven occupancy
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

Use compile-time field counts in the existing literal table builder. Keep the
growth policy, hashing, value evaluation and class field guards shared with
ordinary tables. Keep the default headroom for observed assignments and
long definition runs, including computed names. Check smaller tables with deletion, re-insertion,
collision and growth. Include both Wasm targets. Validate the assumption about
layout sizes with the for-in and Object.keys branches. Compare a native build
with and without the change on clsx and a growth control, including full text
consumption. Avoid duplicating sizing rules or changing the general allocator.

## Implementation and checks

Use the existing exception-handler walk in literal-tables to collect class
field and growth hints. This replaces the separate field search. The default
capacity remains available when the function assigns a property or the
linear scan sees more than two definitions between allocations. Nested
construction, different control paths and writes through aliases can change
the actual occupancy. This heuristic never replaces the ordinary growth
logic. Hash placement and private for-in snapshot validation now use the same
size. Ambiguous layouts keep the general walk.

Check both Wasm targets with collisions, deletions, getters, frozen objects,
later growth and enumeration order. Check emitted sizes for writes, computed
names and independent pairs. The private snapshot test checks the actual
size comparison and rejection of competing sizes. In native code the two
growth controls have byte-identical text sections before and after the
change. The separate Object.keys work uses the same size argument.

On main 66d0a2905a alone the four clsx loops showed no consistent speedup.
In a separate integration build with #10267 and #10270, the three loops
that only read the resulting length improved in 107 of 108 pairs. The
full-text control remained slower than Bun and V8. The gain depends on
using the smaller table in scans that can avoid materializing keys.
