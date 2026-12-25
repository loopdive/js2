---
id: 7785
title: "Dispatch dense Prepared realm intrinsic selectors through a bounded table"
status: done
completed: 2026-12-04
pr: 7827
sprint: current
created: 2026-12-04
updated: 2026-12-04
priority: medium
horizon: s
feasibility: easy
reasoning_effort: high
task_type: performance
area: runtime
goal: ir-full-coverage
assignee: ttraenkler/codex
---

# Dense realm intrinsic selectors

The Prepared standalone realm resolves a numeric intrinsic ID to a held value. The measured Acorn runtime compared 136 IDs sequentially in this function. Their range contains 165 possible values.

For 4 through 256 held entries, use a Wasm `br_table` when the integral ID range has at most two slots per entry. Normalize by the first ID and branch to the instruction sequence for the selected value. A hole and the default target trap. A repeated ID selects the first entry. Smaller, sparse, and larger sets retain the ordered equality comparisons.

## Verification

`tests/prepared-realm-intrinsic-dispatch.test.ts` executes the emitted Wasm. It checks reference identity on unsorted entries and duplicate IDs, traps on holes and out-of-range signed values, and exercises the small, sparse and over-256 comparison path. On the main-based port, a separate comparison covered 574 reference identities or miss traps across seven table shapes, including exactly 256 and 257 arms, both signed i32 boundaries, and density at and just beyond the cutoff.

## Measured Acorn integration

The isolated source change was measured on commit `f2d832f06887` against `5871ae329461`. The Acorn integration later combined it with checked property writes in `c4de9b62180b`. This PR ports only the intrinsic selector and its focused test onto upstream main `9c8134d10fb1`.

On the isolated integration pair, both raw and O4 builds matched 23/23 Acorn ASTs. All 42 JS-host default, JS-host direct and standalone direct comparisons were byte-identical. The raw module shrank by 547 bytes, from 4,674,685 to 4,674,138. O4 shrank by 545 bytes, from 4,589,349 to 4,588,804. Only one function body changed in either binary comparison. The optimized control and candidate SHA-256 hashes were `3577694fed4fb19ee9c25f5320d11d4659476a2059a88ea491f81dc90c1db76e` and `e3c885a7a23293d2414bdd6453feba3c20ea13d7fa7220d8043f8365604f0214`.

Acorn 8.16.0 and Node 25.9.0 repeated the warm timing comparison in fresh processes with 36 balanced blocks in each order. Forward wall medians were 146.10 and 140.20 ms (paired change −3.68%, 95% interval −4.31% to −2.84%). Reverse medians were 148.98 and 142.91 ms (−4.15%, −4.89% to −3.64%). The earlier 18-block forward interval included zero. Across three separate profile pairs the selector's mean self time fell from 9.14 to 2.19 ms per parse.
