---
id: 10929
title: Separate TypeScript checker work from startup and warm-up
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
related: [10921, 10903, 10854]
---

## Decision

Focus on work inside the checker. Across twelve paired groups, a median
97.58% of the difference in retired instructions between LLVM and Bun AOT
fell inside the twelve calls. The rest includes setup, initialization,
output and shutdown. Changing startup alone would leave almost all of the
instruction gap in this workload.

Keep the primary time score and the later window separate. The Node
process kept reducing its instruction count after call twelve. Run longer
controls before claiming parity. Instruction counts include background
threads and cannot predict elapsed time.

## Archived control

This is TypeScript 5.9.3 [checking and emitting](../../benchmarks/typescript-check-emit/README.md)
on the 29-file graph from `fa140b988e287c9c21466f2bdc961fe1f4998b8b`,
Apple M4, LLVM 22.1.8 with profile training, Node 25.9.0 and Bun 1.5.0
built with `--compile --aot`. Graph SHA-256
`e2b717e9a17f97d46b1318c906fdd8909b91df8d03b96f3499b0fb54be3964bb`.
The newer 30-file graph and the npm transpile-only row are separate.

Each entry is the median across processes of the mean per call in
that window. Instructions and cycles are in millions. Speed is the
median of the paired reference time divided by LLVM time.

| Calls | Runtime | Instructions | Cycles | ms | LLVM speed relative to row |
| --- | --- | ---: | ---: | ---: | ---: |
| 5–12 | LLVM | 498.17 | 119.80 | 34.73 | 1.00× |
| 5–12 | Node | 535.03 | 254.26 | 31.87 | 0.97× |
| 5–12 | Bun AOT | 152.29 | 59.74 | 16.47 | 0.46× |
| 9–12 | LLVM | 497.45 | 115.24 | 33.20 | 1.00× |
| 9–12 | Node | 450.41 | 201.44 | 28.59 | 0.85× |
| 9–12 | Bun AOT | 149.96 | 58.66 | 15.87 | 0.46× |
| 37–48, longer control | LLVM | 497.35 | 117.30 | 33.67 | 1.00× |
| 37–48, longer control | Node | 383.19 | 158.54 | 23.59 | 0.73× |
| 37–48, longer control | Bun AOT | 148.88 | 52.72 | 13.42 | 0.40× |

The first call in the primary run took 34.89, 130.01 and 19.56 ms
respectively. Native initialization separately took 22.74 ms. Peak
process RSS medians were 331, 302 and 59 MiB. The drivers retain results
differently, so these peaks cannot isolate compiler allocations.
One-minute load averages ranged from 10.23 to 10.72 in the primary run
and 7.67 to 8.06 in the longer control. Times under contention are
diagnostic only. No compiler or module-size change was tested.

## Repeat the comparison

1. Use the same [trained objects](10921-profile-order.md) and unmodified
   upstream workload blob `1194a651247ac7f07277e69eaecfa73efbf48436`.
   Keep the default link order. In a separate C entry point run
   `js2_prepare` once. For each call bracket the monotonic timer and
   `js2___npmCompatStandaloneBenchmark(1., 0.)` with
   `proc_pid_rusage(getpid(), RUSAGE_INFO_V4, ...)`. Subtract
   `ri_instructions` and `ri_cycles` separately. Reject missing counters.
2. Expose the same two counters through a Node-API addon loaded with
   `process.dlopen` in both JS drivers. Bracket `run()` and its timer.
   After the measured calls repeat twelve empty brackets substituting
   the reference string. Median empty intervals retired 13,524 instructions
   on Node and 8,065 on Bun. Leave this overhead in the measurements.
3. Run all six orders of three fresh processes twice for twelve calls
   and once for 48 calls. For the latter relink only the C driver with
   the same 17 program objects, then rebuild the Bun driver. Use
   `/usr/bin/time -l` for each process total. For each group divide the
   LLVM minus Bun difference of summed call counts by the corresponding
   difference of process counts. Take the median across groups.
4. Compare every JS result after timing. Check each timed native length
   and its final answer, then separately compare every native answer.
   Each answer includes all emitted JS and the count and endpoints of
   40 diagnostics. Interior diagnostic messages are outside this oracle.
   Each answer is 21,738 UTF-16 code units. SHA-256 of twelve consecutive
   UTF-16LE answers is
   `4a6ede8eb2955fe6eeac493756bf1813038f4b21820c6be9c6d58dc5cd3f1664`.
