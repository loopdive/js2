---
id: 7802
title: "Group four ordinary own-data copies in Prepared standalone"
status: done
created: 2026-12-05
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [7352, 7756, 7795, 7801]
sprint: current
---

# Group four ordinary own-data copies in Prepared standalone

Acorn transfers four fields of the current token into its previous-token fields after the optional token callback. Prepared IR lowers those transfers as four adjacent ordinary copy groups.

## Implementation plan

- Select the four literal-key transfers in the existing Prepared group pass. Require the same SSA receiver, consecutive read and write operations, and a single use of each copied value. Pass that plan directly to lowering.
- Reuse the ordinary receiver, descriptor and key checks. Load the property table and its mask once. Verify the exact live key at each hinted index and resolve stale hints with the existing ordinary own lookup.
- Verify every source and writable destination before writing. Copy each current source value in source order so an earlier destination may also be a later source. On a miss, continue with the same four original copy groups. This preserves the order of getters, writes and exceptions.
- Keep the existing location branch and replacement group in Acorn's finishToken. Check aliasing, null values, accessors, strict writes and an intervening call in a focused native compiler test.

## Verification

- With unchanged Acorn 8.16.0 and resident input, the final compiler produced 52.03 and 53.38 ms warm medians. The direct predecessor produced 53.96 and 53.40 ms. The paired elapsed reductions were 3.36% and 0.09% over 120 blocks per order. The reverse-order interval crosses zero. Native V8 took 3.27 and 3.21 ms.
- The four comparisons with one build per process ranged from 1.52% faster to 0.74% slower. On a separate composition with the trivia scanner, paired elapsed fell 0.83% in one order and rose 0.26% in the other. The composed medians were 50.64 and 51.22 ms. Deno Core was 2.13% faster in one order and 0.90% slower in the other.
- Switching between the group and the four ordinary copies in one separately instrumented O4 module and instance reduced Acorn elapsed by 1.57% and 1.19%, with both intervals below zero. This isolates the work saved by the group. The compiler-built O4 module added 980 bytes.
- The ordinary-lookup-only batch was inconclusive in both Acorn orders. With verified index hints, all 41,890 self-parse groups and 5,174 Deno groups took the fast path. Hints resolved 333,666 of 335,120 self-parse lookups and 41,178 of 41,392 Deno lookups.
- Raw and O4 matched 23 exact AST cases and Deno. O4 matched all 41,889 Acorn token labels and spans plus EOF. The 42 historical compatibility artifacts matched their controls byte for byte. All 12 focused tests passed. A production-emitter regression traps on a false batch miss and verified that deleting and reinserting a colliding key reaches the live entry.
- Type, inventory, coercion, import-cycle, oracle and source-size gates passed. The dead-export preservation witnesses and fresh adversarial source review passed. The review findings were fixed and rechecked.
