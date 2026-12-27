---
id: 9983
title: "Let range analysis release replaced functions"
status: done
sprint: current
created: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: npm-library-support
related: [9931, 9797, 9967]
---

# Let range analysis release replaced functions

A large npm build can replace function bodies while consulting the same
integer range and signed zero analyses. Strong maps from functions to their
facts and the solver edges keep the old bodies live even if the caller drops
them. The known call table also retains each entire callee.

## Changes

- Cache function-specific facts by weak identity. Keep only the unit and
  parameters for known calls. A rewritten function can share its signature
  with the earlier one even when its local value numbers mean different things.
- Drive the solver in the original insertion order from its existing work
  map. Include readers with no writes. Release the work map, readers and
  writes once all narrowing rounds finish. Keep solved values for lookups.
- Check original and rewritten bodies, a direct call, signed zero, globals
  and read-only readers. Verify retention separately from correctness so
  garbage collection timing cannot make normal tests flaky.

## Verification on 2026-12-27

On be71ba27777f and Node 25.9.0, use 120 groups of a caller, callee,
read-only reader, reader and writer of shared storage, simple body,
replacement and two signed-zero variants. Keep the analyses and one control
function live. After six collections in each of three paired runs, references
to all 1,080 dropped functions and first instructions survived before and
none survived after. Median retained heap deltas were 9,567,608 and 1,710,912
bytes. The live function and its cached result survived. This measures
post-solve retention on synthetic inputs, not peak memory in an npm build.

A 15-function prepared integration including #9713 yielded the same IR digest
and let the five bodies unique to the solver go before finalization. Input
bodies still referenced by earlier phases cannot yet be collected.

The focused 25 checks passed. Six suites passed 101 of 102 in UTC and
100 of 102 in Europe/Berlin. The unchanged compiler reproduced the two
#8884 differences, an expected js.bitor absent in both zones and a date
mismatch in Europe/Berlin. The existing assertions are unchanged.
