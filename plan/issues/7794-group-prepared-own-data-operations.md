---
id: 7794
title: "Group Prepared IR own data reads and writes"
status: done
sprint: current
created: 2026-12-05
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: ir-full-coverage
depends_on: [7793]
assignee: "ttraenkler/codex-acorn"
---

# Group Prepared IR own data reads and writes

## Implementation Plan

Select a read followed by a copy to a distinct named field, or a read followed by two writes to the same receiver. Use the existing constant key and receiver-kind facts in Prepared IR. Only literal loads may move ahead of the read. Keep calls, evaluation of write operands and all other effects outside the group.

Use one native code builder and the existing descriptor layout and key identity comparison. On an ordinary receiver, probe the first slot of each key and require both exact live data descriptors and the necessary writability before any store. The general read and write operations handle every miss. A null result asks the caller to take that path, so the helper refuses a raw null property value before writing. There is no allocation or profile data in the compiled fast path.

Verify that the original read value is returned and that fallback preserves getter effects, null receivers and the first write when the second throws. Exercise both cases through the normal Required Standalone compiler and compare the pinned Acorn corpus before and after O4.

## Evidence

With runtime-uploaded input on the local compiler stack, the instrumented build used 213,177 fast copies and 41,891 fast replacements during the Acorn 8.16.0 self-parse. The timed build omitted counters. It used 2.4% and 4.0% less paired thread CPU time in two measurement orders. Elapsed time fell 2.6% and 3.0%. The optimized artifact matched all 23 native ASTs and the Deno Core fixture. The Deno timing intervals include zero.

The isolated patch on the published property-read fusion branch passed 58 focused tests. The new regression also checks that the compiler leaves an intervening effect outside the replacement group.

On the exact public base at PR 7837, the control and candidate each matched all 23 native ASTs before and after O4. The raw candidate had zero imports and zero recorded abort bodies. The official embedded-input harness used 16 warmups and 36 paired runs in each order. Candidate thread CPU time fell by 4.9% and 5.0%, with elapsed time down 3.9% and 5.0%. The median candidate elapsed times were 157.4 and 154.7 ms. Native Acorn on V8 took 5.4 and 5.6 ms. O4 size moved from 4,516,157 to 4,517,092 bytes.
