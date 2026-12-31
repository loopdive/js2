---
id: 10370
title: "Keep constant Boolean fields in wide record constructor fills"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: medium
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [9597]
assignee: "ttraenkler/codex"
---

# Keep constant Boolean fields in wide record constructor fills

The standalone dynamic MagicString benchmark on December 28 still called the
single-key writer eight times per operation for each of three seeds. In the
unoptimized constructor an integer constant followed by a call to the Boolean
boxer interrupted a sequence of assignments. The prepared program identifies
the specific helper that returns an interned Boolean without allocating.

## Implementation Plan

- In `src/backend/wasmgc/program/wide-record-runs.ts`, teach `RunReader` to
  recognize a literal followed by the interned Boolean boxer as one pure value.
  Resolve the trusted handle from `invocationContext.booleanDemand` in
  `assignmentRuns` using the same physical indices as `calleeIn`.
- Share the operand check with the existing integer box, keeping single
  operands distinct from conversions. Preserve the existing local and
  prototype checks, ordered writes on a miss and live local definitions.
- Keep the replaced range and the keys in sync. Include the step reaching
  the 19-key boundary, even when it contains several writes. Retain only
  the earlier complete steps when a group fails partway through.
- Check the generated fill and the results against Node in a focused test.
  Include prototype mutations, effects, and thrown errors. An unknown or
  allocating call must still end a run.
- Compare unmodified `f1b0a7d3` and this patch in the same standalone dynamic
  benchmark. Count warm single writes separately from timing the complete
  operation, and report artifact size independently.

Acceptance requires a wider fill on the real constructor, fewer single writes,
matching results for changing inputs and no measured slowdown. Keep one
recognizer for pure operands, with no package or source name checks.

## Result

`RunReader.atStart` now recognizes a single operand with an optional box for
both local definitions and assignment values. It accepts a Boolean conversion
only for `i32.const 0` or `i32.const 1` and the registered interned boxer.
Finding a definition looks ahead at most two instructions. Prototype
checks and original writes on a miss are unchanged.

Review exposed two boundaries in the existing reader. It now advances the
end of the replaced range before testing the size limit again. A group
that fails partway through restores its incoming receiver, key count,
value count and scratch locals. A scratch local masks its previous value
until the next definition, so speculative writes leave that value intact.

The first experiment also admitted leading Boolean flags. Three.js then
emitted twelve fill helpers instead of six, moved the third Vector3 field
from slot 5 to 9, grew by 2,697 bytes and took 2.45% longer in the paired
comparison. The measured version extends a run only after the existing
`MIN_WRITES` threshold. That preserved MagicString's improved binary and
restored Three.js byte for byte, both before and after optimization.

### Measurements

Local Node 25.9.0, December 28, 2026. Compared `f1b0a7d3d4912aa7cd3e0c4db25c9c33fe1e0f76`
with that checkout plus the Boolean extension. Rebuilding after the range
fixes produced byte-identical copies of both measured candidates before
and after optimization. Built each pinned package with
`scripts/generate-npm-compat-report.mjs --perf-only --no-write --lane standalone-dynamic`
and `--inspect-binary`. The uninstrumented standalone WasmGC modules have no
imports and used verified Binaryen O4. The comparison ran both binaries and
the native package in each process, rotating all six execution orders and
reversing the binary order in the second process. Each process used 36 warmup
and 48 measured groups. All checksums agreed with Node, including 28 seed and
length combinations for MagicString and 44 for Three.js before timing.

Times are median nanoseconds per operation. The paired change is the median
of each group's relative difference.

| Warm workload | Calls per group | Base | Patch | Node | Paired change | Faster groups |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| MagicString 1.5.3, append and stringify | 150,000 | 145.68 | 128.80 | 2.19 | −11.76% | 93/96 |
| Same two binaries, repeated | 150,000 | 170.35 | 148.31 | 2.40 | −12.61% | 92/96 |
| Three.js 0.185.1, Vector3 length | 60,000 | 66.35 | 65.24 | 5.80 | identical binaries | 54/96 |

Separate npm reports recorded 160.34 ns for the base and 125.70 and
178.08 ns for the same patched MagicString bytes. The paired runs control
for this variation in machine load. The patch still trails native Node.

Function entry counters on separate unoptimized copies after 300 warmup
operations showed one fill of 8 fields on the base, one of 12 with the
patch and 8 versus 4 calls to `__write_wide_key` for each of the three
dynamic inputs. The four remaining fields follow the options branch.

| O4 module | Bytes | SHA-256 |
| --- | ---: | --- |
| MagicString base | 410,719 | `321561dcad0b9280cee40519eca0699f12a472b54ca501e0d3ea72ec3e1b37db` |
| MagicString patch | 410,401 | `80e409beb9b442b326d8089fffe3e3d61c3555dc5263bd360b92fe0d98c166eb` |
| Three.js base and patch | 1,957,983 | `48a952d2fde7cf2babe8bf061309ede3731963f1c73206d5f03408b6d94fa6ad` |

### Checks

All 41 tests across the five wide record suites passed locally. The new
test compares values, enumeration order, setter effects and exceptions
with Node. The base fails its seven-field assertion with a three-field
fill. The unrestricted variant fails the check for a leading flag. The
final version stops before the effectful call and the fresh allocation.

Before the range fixes all three boundary cases lost their fills.
The compiler now retains the first three keys when a second
group repeats the second key. A final Boolean assignment at key 19 and
a three-key group spanning keys 19–21 are included in full, with no
single-key stores left after the learner. All three constructors still
produce the same values and property order as Node.

Six local checks on packed instructions isolated the range errors. The
old reader reported 75 rows when the last write required 79 and the last
group of three or five required 85. Partial groups claimed 4, 5 or 7 keys
for 3 writes. The revised reader returned the expected ranges and key
counts in all six cases.

All 18 additional local recognizer probes passed. They included both
function handle forms, missing metadata, a same-named allocator, trapping
operands and calls, receiver changes and a scratch local read after the run.
