---
id: 10954
title: Measure cross-unit indirect call promotion in the native TypeScript checker
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: optimization
area: compiler
goal: npm-library-support
related: [10549, 10864, 10921]
---

## Decision

Keep the native compiler unchanged. Retaining three cross-unit definitions
through profile use lets LLVM promote five indirect calls. This adds 16,512
bytes to the executable and shows no reliable warm improvement. It still
pays for the dispatcher and for preparing arguments before the call.
Investigate eliminating that work before considering a general import policy.

## Implementation plan and evidence

Count actual target slots at indirect calls in the linear method dispatchers.
Then test the LLVM transformation separately, retaining the existing
signature checks, receiver, arguments and indirect path. Compare the full
TypeScript 5.9.3 check and emit workload against two runs of each native
binary, Node and Bun AOT. Keep the two source graphs separate.

### Integrated module

For the 30-file graph at `9875beb1e2e5`, the raw Wasm SHA-256 starts with
`9aae8b4aa15c784b`. Instrument a copy of the module. At each of the 459
indirect calls in 27 method dispatchers, record a site number and a copy
of the final local holding the table index in a second memory. Check the
active element segment and signature of every observed target. Reset
the counters after initialization and before each invocation. All three
answers matched the 21,738 UTF-16 code units of the reference. The output
reader added no calls to the counters.

In each of the two follow-up invocations, 49 sites made 424,120 calls.
The fourth indirect site in the two-argument dispatcher reached the same
body on 23,508 of 23,508 calls. The third in the one-argument dispatcher
reached that body on 10,397 of 10,477. Together they account for 33,905
calls to that body, about 8% of the observed indirect calls. The busiest
site alone had 197 targets. These counts describe the repeated input only.
The first invocation had three other calls at that fourth site.
No counter proves a target or authorizes bypassing a getter or a call.

### Controlled LLVM experiment

The retained 29-file build at `fa140b988e28` has the original units,
objects and merged profile. Use the same LLVM 22.1.8 on Apple M4,
`-ffp-contract=off -mcpu=native -O3` and the profile-use errors from
`src/native/execution-profile.ts`. Preserve the whole caller unit.
Extracting the dispatchers changed the profile hash and was rejected.

1. Find the targets with `llvm-profdata show --ic-targets`. Select the
   two trivial unary bodies numbered 130 and 134 and the four-argument
   body ending in 15672/15682. Names locate these archive entries only.
2. Append copies as `available_externally hidden` with the required external
   declarations to `program-11.ll`. Leave their original definitions in
   place. This control reproduces the original object byte for byte.
3. In the variant alone, list the same three addresses in
   `@llvm.compiler.used` in the `llvm.metadata` section. With
   `-Rpass=pgo-icall-prom` and `-Rpass-missed=pgo-icall-prom`, check
   the change from missing targets to five promotions. These cover
   331,260, 124,913, 195,840, 60,981 and 282,101 observations from
   training. The resulting ARM64 bodies retain indirect calls on misses.
4. Link each object with the same remaining objects and counting driver.
   Before and after timing each binary, check twelve consecutive full
   answers (521,712 bytes). Each timed invocation checks the output length.
   Each timed native process checks its last answer. Node and Bun compare
   all answers after timing. The reference covers all emitted JavaScript
   plus the diagnostic count, first and last diagnostic.

| Artifact | SHA-256 prefix |
|---|---|
| Original caller unit | `13385b932cba0806` |
| Training profile | `beed4a43a3089942` |
| Original and control object | `ca808a939c72568b` |
| Variant object | `287f819ca03d830c` |

## Paired results

Two blocks of six groups balance position and adjacent process order.
Each group runs each native executable twice and each JS engine once.
Take the mean of calls 5–12 in each process, then average the two
replicates per native executable. Times below are medians across groups
in milliseconds. The first call excludes initialization.

| Variant | First call | Warm | Process including 12 calls |
|---|---:|---:|---:|
| Node 25.9.0 | 94.42 | 23.12 | 522.58 |
| Bun AOT 1.5.0 | 16.35 | 11.56 | 156.59 |
| LLVM control | 26.79 | 25.32 | 333.04 |
| LLVM with retained targets | 27.04 | 25.37 | 333.32 |

Median paired warm time increased 0.97%, with 5 of 12 groups faster.
The descriptive 95% bootstrap interval over groups spans −0.31% to
+1.93%. Warm retired instructions increased 0.019% paired. The executable
grew from 150,817,112 to 150,833,624 bytes. Recompiling the caller unit
took 34.53 and 39.52 seconds once each under variable load. These are
single unit timings. Full build time and retained heap were not measured.
No comparison here establishes current main performance.
