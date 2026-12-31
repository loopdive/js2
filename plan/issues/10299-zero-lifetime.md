---
id: 10299
title: Release signed-zero propagation storage before solving integer ranges
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [9277, 9797, 10071]
---

## Problem

The published jsdom 30.0.1 package entry reached its 900 s limit.
That result does not isolate a phase. The signed-zero solver keeps its
work arrays, graph and place accesses alive for the lifetime of the
integer range analysis, even after reaching its fixpoint.

## Implementation plan

In src/ir/analysis/zero-signs.ts keep only a predicate over each
function's result bytes. Pass the original place accesses directly to
program-ranges.ts for building its sharing graph. Preserve traversal
order, cross-function propagation, host visibility and reanalysis of
rewritten functions. Use one result representation for both paths and
no second walk of the instructions.

Check signed-zero observability through globals, calls and rewrites.
Compare answer digests and retained memory on captured jsdom and
Stylelint IR. A replay result alone cannot establish that the package
entry completes.

## Verification

On 2026-12-28, Node 25.9.0, d82a990f090968 with and without the two
analysis changes. The samples contain 147 functions from jsdom and
275 from Stylelint. Each cell compares four fresh processes per build
in alternating order. Bytes are median increases in heapUsed plus
arrayBuffers across ProgramRanges construction, holding input and
result live and collecting three times before and after.

| Sample | Before bytes | After bytes | Saved | Before ms | After ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| jsdom | 6,620,382 | 5,713,578 | 13.70% | 51.73 | 52.47 |
| jsdom, definitions preloaded | 3,143,844 | 2,261,804 | 28.06% | 31.14 | 32.07 |
| Stylelint | 27,325,579 | 23,737,964 | 13.13% | 229.74 | 234.07 |
| Stylelint, definitions preloaded | 9,842,421 | 6,274,974 | 36.25% | 134.03 | 134.22 |

Retained memory fell in all 16 pairs. Construction took longer in
12 pairs. These measurements cover helper functions only. Peak memory
and full-package speed need separate measurements. Both digests matched
across the 32 processes, including sign queries on 19,884 and 127,115
value IDs, ranges for 16,167 and 113,069 definitions and call signatures.

The signed-zero, value-definition, range-lifetime, array-range and
bitwise-range suites passed 131 tests. The new case in
tests/issue-9797-value-definitions.test.ts traces a divisor across
two globals and checks a replacement writer. As before, rewrites have
to preserve the program's place relationships.

The output of scripts/prepared-byte-identity.mts matched for all 805
programs. There were 781 byte-identical binaries, 23 unchanged refusals
and one unchanged duplicate normalized source name exception.
