---
id: 9995
title: "Keep only the graph and integer facts for inline predicates"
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
related: [9967, 9983, 9985]
---

# Keep only the graph and integer facts for inline predicates

The compiler uses predicate analysis while inlining calls in the Jest entry.
Without profile data it still retained the per-value maps, pending sets and
call records of the return solver. Only the graph is needed there. Separate
the two purposes, keeping the profiled return solver intact.

Represent local SSA facts by numeric properties on a null-prototype object.
An absent ID means the solver has no result yet. A present entry with an
undefined value means an unknown range. Keep that distinction through joins,
including sparse value IDs. Test both profiled and unprofiled calls with
known and arbitrary inputs. Measure retained analysis memory separately
from total compile time and peak memory.

## Verification

On be71ba27777f with this change, the repository type check and five focused suites (98/98 each with Prepared validation on and off) passed. Both sparse-ID controls failed when present undefined was treated as absent.

An isolated Node 25.9.0 fixture with 1,100 callers measured retained analysis heap after GC across two opposite process orders. Mixed operations went from 33.19 to 6.93 MB, dynamic boxing from 26.90 to 4.67 MB and exact-number arithmetic from 37.37 to 11.08 MB. An older Jest compiler profile confirms that the entry exercises this code. These are isolated measurements of retained analysis data. Package peak memory and speed remain open.

The regression cases live in `tests/prepared-integer-contexts.test.ts`.
