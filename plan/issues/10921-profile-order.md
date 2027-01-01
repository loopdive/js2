---
id: 10921
title: Measure profile-guided function order in the native TypeScript checker
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: optimization
area: ir
goal: npm-library-support
related: [10832]
---

## Decision

Keep the existing Darwin link order. Grouping functions by training
activity concentrates their entry addresses. The paired measurements
below leave the direction of the warm time change unresolved. The
compiler can stay simpler by omitting order generation and a target
specific link option. Recheck on an idle machine before revisiting it.

## Isolate the linker

Use the [check and emit workload](../../benchmarks/typescript-check-emit/README.md)
with TypeScript 5.9.3. These measurements use the archived 29-file graph
from `fa140b988e287c9c21466f2bdc961fe1f4998b8b` on an Apple M4 with
LLVM 22.1.8. The input graph SHA-256 is
`e2b717e9a17f97d46b1318c906fdd8909b91df8d03b96f3499b0fb54be3964bb`.
Keep these results separate from the current 30-file graph and from
the npm transpilation benchmark.

1. Save the trained link arguments, the same 18 object files and the
   merged profile. Relink a control with the original options. Keep
   the order of object files and change only the output path and the
   presence or content of the order file.
2. Run `llvm-profdata show --all-functions --counts training.profdata`.
   Use the maximum block count as a ranking signal. It can count loop
   iterations. Exclude duplicate names and zero weights. Match the
   remaining `fn_` names against the trained executable with
   `llvm-nm -n --defined-only`. All 10,466 matching symbols occur
   in every final executable.
3. For **count**, sort by decreasing weight then by name. For
   **bucket**, sort by decreasing integer bit length of the weight.
   For **density**, divide weight by the distance in bytes to the next
   symbol or end of `__text`, with a floor of four bytes. Sort descending.
   Keep the original symbol order within ties for bucket and density.
4. Write one Mach-O symbol per line including its leading underscore.
   Pass `-Xlinker -order_file -Xlinker path` to clang. Inspect the final
   addresses with the same nm command. Count distinct addresses divided
   by 16,384, rounded down, for weights at least 100,000 and 10,000.
   This measures where functions start. It cannot count page faults or
   instruction cache misses.

| Order | Pages for 201 entries | Pages for 914 entries | Link seconds | Peak RSS MiB |
| --- | ---: | ---: | ---: | ---: |
| Control | 100 | 328 | 1.62 | 331.05 |
| Count | 43 | 172 | 0.86 | 327.42 |
| Bucket | 49 | 182 | 0.83 | 327.42 |
| Density | 59 | 211 | 1.10 | 327.59 |

All four executables are 150,816,872 bytes with 81,257,116 bytes of
`__text`. Reading and filtering the profile took 1.28 s. Each link was
timed once, control first. File caching may favor the later links.
No compile or training time was measured. Median peak RSS fell by about
3.6 MiB while the median process footprint stayed within 16 KiB of the
control. This does not establish a reduction in live heap.

## Full checker measurements under load

Run three blocks of six groups, one fresh process per variant per group.
Balance both position and adjacent ordered pairs within each block.
Include Node 25.9.0 and Bun 1.5.0 built with `--compile --aot`.
Each call creates a program, checks it and emits JavaScript in memory.
Average calls 5 through 12 per process. Report the median of those
averages and separately the median of the 18 within-group time ratios.
The latter preserves pairing as system load changes.

| Order | First call ms | Warm ms | Paired warm change | 95% interval | Faster groups | Paired cycles change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Control | 45.34 | 41.94 | — | — | — | — |
| Count | 45.05 | 37.62 | +3.70% | −12.84% to +16.04% | 8/18 | +1.13% |
| Bucket | 41.47 | 39.57 | −1.32% | −11.05% to +3.34% | 10/18 | −0.94% |
| Density | 44.22 | 42.82 | +0.74% | −13.13% to +17.78% | 9/18 | −0.86% |
| Node | 188.03 | 38.68 | | | | |
| Bun AOT | 22.63 | 18.11 | | | | |

Native initialization precedes the first call and took 30.56–31.35 ms
across the four medians. Process counters from `/usr/bin/time -l` include
startup and all calls. Paired retired instruction changes were within
0.22%. The control retired 6.22 billion instructions per process compared
with 1.97 billion for Bun. Reducing the work on frequent paths merits
investigation beyond changing code placement.

One-minute load averages ranged from 13.00 to 18.91. Bootstrap intervals
use 10,000 resamples of the 18 paired ratios with replacement and the
2.5th and 97.5th percentiles. They cannot correct for contention or
serial dependence. The count order illustrates the danger of dividing
unpaired medians. Its lower absolute median coexists with a higher median
paired time. These data cannot establish parity with V8.

## Correctness boundary

Every timed native executable separately returned the expected 21,738
UTF-16 code units in check mode. Each order also passed twelve consecutive
full comparisons in a separate verification executable with the C driver
replaced. Timed native calls checked lengths. The reference covers all
emitted JavaScript and the count and endpoints of the 40 diagnostics.
It cannot catch a change confined to the middle 38 diagnostic messages.
The SHA-256 of twelve consecutive UTF-16LE answers was
`4a6ede8eb2955fe6eeac493756bf1813038f4b21820c6be9c6d58dc5cd3f1664`.
