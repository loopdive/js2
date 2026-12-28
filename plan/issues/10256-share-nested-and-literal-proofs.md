---
id: 10256
title: Share nested field proofs and short string comparisons in Prepared code
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: hard
task_type: performance
area: ir, compiler
goal: performance
related: [7682, 10249]
---

# Share nested field proofs and short string comparisons in Prepared code

## Implementation Plan

- In `nested-field-proof.ts` and `nested-receiver-fields.ts`, let the
  existing receiver check cover optional false predicates without making
  them a precondition for other fields. Preserve exact values when read.
  Reuse one set of invalidation hooks across all consumers.
- In `literal-string-equality.ts`, share the existing literal exclusion
  plan when a flat string has nullable storage. Check the actual buffer
  once. Retain the general path for unsupported values and exact matches.
- Evaluate the same changes with deferred insertion sequence stores in
  compact records. Check materializations, property lookups, allocations,
  native code size and stack accesses as well as instruction counts.
- Compare the current main checkout, the callback change, and combinations
  using paired warm Acorn 8.16.0 self-parses on stock V8. Train only on
  esbuild and Axios. Use independent processes and identical control
  copies. Keep validation, instrumentation and timing separate.

## Acceptance

- Validate the original method, getters, descriptor changes, reentry,
  alias writes and replacement. Test missing buffers, offsets, UTF-16 and
  short exclusions. Fall back at the original operation.
- Compare full ASTs, tokens, API calls and mutations before and after O3
  and with PGO. Preserve the ordinary compiler pipeline.
- Reject speculative variants whose extra work is unjustified by measured
  runtime, code size or simpler emitted code.

## Results on December 28

The receiver proof now uses the same bit test as method groups. Only a
predicate may consume a known false value. A value read still loads the
live field. Refill checks own data without invoking JS. Replacement,
deletion, accessor installation, alias stores and reentry exercise the
original operations on a miss. Five sequences each produced one cold
lookup, three hits and two misses after mutation. All three flat-string
consumers share the backing check and keep their original exit depth.

### Full runtime-input self-parse

Stock Node 26.15.1, V8 14.6.202.34, ARM64. The driver accepts different
UTF-16 inputs. Timings exclude loading and validation. Ten groups compared
five variants. Six more compared main, the retained build and V8. Each
group used a fresh process, two copies per variant, 72 warmups, alternating
order and balanced adjacent pairs. Each copy discarded and then measured
40 parses in the first design and 24 in the second. Times are medians.
Ratios come from paired samples. MAD is median absolute deviation.

| Build | Wall ms | MAD ms | Thread CPU ms | Wall / V8 | MAD of ratio |
| --- | ---: | ---: | ---: | ---: | ---: |
| Stock V8 | 7.262 | 0.233 | 7.069 | 1 | 0 |
| Main with PGO | 10.703 | 0.458 | 10.402 | 1.472 | 0.041 |
| Combined with PGO | 10.300 | 0.578 | 10.002 | 1.440 | 0.053 |

Paired change against main was −3.02% wall (14 of 16 groups faster)
and −2.73% thread CPU (16 of 16). Duplicate-copy wall differences were
−0.40% on main and +0.57% on the candidate. A separate six-group repeat
of the incremental comparison combined with the ten shared groups gave
−2.66% wall and −1.88% CPU against the callback and compact-key change
alone. This is a local result. Some individual groups and controls vary
more than the effect.

### Evidence from separately instrumented modules

| Metric | Main | Callback and compact keys | With nested reads and literal checks |
| --- | ---: | ---: | ---: |
| Bytes before O3 | 1,365,638 | 1,365,935 | 1,368,483 |
| O3 bytes | 1,161,885 | 1,162,112 | 1,163,774 |
| Final bytes | 1,279,014 | 1,279,685 | 1,279,685 |
| Operations before O3 | 163,972,506 | 162,616,667 | 160,579,675 |
| Operations after O3 | 127,497,564 | 126,256,015 | 124,422,698 |
| Final operations | 131,391,110 | 130,178,894 | 128,300,309 |
| Direct calls | 685,887 | 684,097 | 679,877 |
| Indirect calls | 7,090 | 2,004 | 2,004 |
| Struct reads | 11,678,107 | 11,510,722 | 11,127,850 |
| Reference tests | 3,903,392 | 3,855,243 | 3,820,123 |
| Allocations | 99,896 | 99,896 | 99,896 |
| Native bytes across 16 sampled bodies | 167,080 | 167,104 | 164,268 |
| Static stack references in those bodies | 12,765 | 12,771 | 12,681 |

The two new changes individually saved 1,260,102 and 618,483 operations.
The scanner dropped 41,890 reads each of the root, owner and optional
leaf. Its native body grew from 21,520 to 21,880 bytes. The scope check
shrank from 15,080 to 11,908 bytes. Counted array reads and allocations
were unchanged. Different inlining choices shifted 505 lookups between
helpers without increasing their combined property table loads.

The alternative compact-record change initially triggered 1,812
conversions during a speculative emptiness check, costing 12,684 extra
allocations. Using the live count fixed that. Adding this version changed
paired wall time by less than 0.01% and thread CPU by +0.21% over the
retained version in ten groups. Keep the existing implementation.

### Validation

The retained implementation reproduced all three training profiles,
timed modules and independent checker modules byte for byte. At all three
stages, 23 ASTs, 41,890 tokens including EOF, two APIs, three replacement
methods and 361 mutations matched. The driver read 38 inputs in both
orders and accepted subsequent input after a rejection. The nine focused
suites passed 53 tests, including deletion, alias mutation, inherited
methods, reentrant getters and nullable buffers.

Warm CPU samples still concentrate in token scanning and context updates.
A candidate for the next measurement is the repeated indexed RegExp test
followed by a computed key read. Reuse an exact match only if the
subject, matcher, protocol and key remain valid across the whole region.
