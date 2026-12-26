---
id: 9806
title: "Keep field predicates visible through grouped receiver analysis"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 8078, 9747]
---

## Implementation Plan

A small predicate is currently folded into a checked wrapper before
grouped-field-misses.ts sees it. The grouped pass on the Acorn build
then sees eight calls to one boxed wrapper and no group at all. Keep
the original direct edge visible through grouping in receiver-arguments.ts
and fused-property-read.ts. Apply small predicate inlining afterwards.
Use one bounded prefix walker for structured conditionals and empty
blocks. Respect local writes, unknown effects and shared buffers. Preserve
the original lookup on bailout and keep argument evaluation on its own
control edge.

Verify that a mixed boxed and bit-valued group in nested blocks reaches
four calls. Test mutations, getters, exceptions and re-entry. Compare the
regular compiler before and after the change, raw and optimized, against
the Acorn corpus and stock V8. Check code growth, dynamic work and paired
timings before deciding whether the combination is worthwhile.

## Result

One bounded walker now handles both plain blocks and the arms of a
conditional. The projected predicate still has a direct call edge during
group selection. Inlining consumes its current body and retires that edge
after grouping. Both stages use callOperands for signatures and targets.
The independent review requested a production-order test. The additional
lane checks recovery at four sites, three before an alias write, and the
same visible results on mutations and exceptions. Review approved.

The input was unmodified Acorn 8.16.0 loaded at runtime, Node 26.15.1 on
ARM64. Eight alternating groups used 82 warmups per lane and 36 rotating
blocks of two parses per lane. Each compiler lane had a byte-identical
control. Medians of group medians average both copies within each block.
Ratios use paired blocks. The profile uses only external training inputs.

| Build | Wall ms | Thread ms | Paired wall / V8 | Wasm bytes |
| --- | ---: | ---: | ---: | ---: |
| Stock V8 | 3.954 | 3.939 | 1 | |
| O3 parent | 8.539 | 8.438 | 2.144 | 1517334 |
| O3 grouped | 8.468 | 8.380 | 2.133 | 1517775 |
| Profiled O3 parent | 7.010 | 6.919 | 1.754 | 1691879 |
| Profiled O3 grouped | 6.902 | 6.810 | 1.758 | 1691789 |

Paired wall change against parent was -0.40% (MAD 0.99 pp) and
-1.11% with the profile (MAD 0.37 pp). Thread time changed -0.47% and
-0.87%. The profiled wall median improved in seven groups and thread CPU
in eight. Control offsets reached 0.98% with the profile. Treat the size
of the gain as uncertain. Raw bytes rose from 1710941 to 1711735.

Separate instrumented profiled run, four comparisons in parseSubscript.
Dynamic operations there fell from 6246222 to 4823270 and reference
tests from 249651 to 173173. Module operations fell from 165299345 to
163842013. TurboFan instruction bytes in this function rose from 14392
to 17360. The increased native footprint warrants tracking.

The separate corpus matched 23 ASTs, 41890 tokens including EOF and two
API cases before and after O3 with and without training. The mutation
driver matched 522 cases across those modes. Typecheck and 75 focused
tests passed. The old unknownProducer test also failed on the parent
because operandPlace now recognizes i32.mul. Exercise that supported case
and retain the negative check with i32.div_s.
