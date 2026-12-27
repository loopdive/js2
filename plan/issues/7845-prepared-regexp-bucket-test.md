---
id: 7845
title: "Bucket indexed Prepared RegExp words and elide Boolean test captures"
status: done
completed: 2026-12-25
created: 2026-12-06
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler, runtime
goal: performance
sprint: current
parent: 7682
depends_on: [7789]
assignee: "ttraenkler/codex"
---

# Bucket indexed Prepared RegExp words and elide Boolean test captures

## Implementation Plan

- Extend the validated no-flags indexed literal-alternation representation in
  the Prepared pattern compiler. Store 64 bucket heads and one link per
  alternative when the pattern has 8–128 alternatives. Use the length and
  first and last UTF-16 code units to choose a bucket. Preserve alternative
  order in the chain and keep the existing hash scan outside this range.
- Route both filters through the existing exact UTF-16 comparison. Keep the
  legacy writer and matcher defaults and compare their emitted bytes with the
  previous compiler. The bytecode compiler still validates the whole pattern
  before the specialized representation can be selected.
- Use the existing realm VM's empty capture array for an authenticated
  no-flags indexed pattern reached from the built-in Boolean matcher. Keep
  IR property access, custom exec dispatch and lastIndex conversion in place.
  Retain ordinary capture storage for exec, split, replace and every other
  matcher representation.

## Scoped Verification

The Prepared Standalone fixture matched Node 25.9.0 in 17 cases. Instrumenting
the final Wasm observed trailer sizes 0, 72, 192, and 0 for 7, 8, 128, and 129
alternatives respectively. Clearing bucket heads made the eligible fixtures
miss while leaving the FNV rows intact. The same probe confirmed identity
reuse of the VM's empty array for indexed Boolean searches, ordinary captures
for exec, split, replace and fallback patterns, and no search after custom exec
or a throwing lastIndex conversion.

Ten source fixtures produced 30 byte-identical, valid Wasm artifacts against
the PR parent across default JS host, forced-direct JS host, and forced-direct
Standalone. The Prepared fixtures produced modules with zero imports.

## Acceptance

- Exercise 7, 8, 128 and 129 alternatives, duplicate and empty alternatives,
  bucket and hash collisions, UTF-16 cases and fallback patterns through the
  regular Prepared Standalone entry point. Check full-match captures, custom
  exec dispatch and observable lastIndex coercion against native JavaScript.
- Inspect the final Wasm for the bucket chain and conditional capture
  allocation. Verify zero imports and unchanged compatibility outputs.
- Rebuild pinned Acorn and validate the full AST and token corpus before
  timing the complete warm self-parse against the current indexed baseline.

## Full source integration and measurement

The regular required Prepared Standalone source build of unchanged Acorn
8.16.0 passed 23/23 exact AST cases, Deno core's full AST (3,877 nodes and
21,369 fields), and exact token sequences of 41,890 Acorn and 5,174 Deno
tokens. Both modules have zero imports and no Prepared abort bodies. The
control was rebuilt from the prior staged compiler composition and reproduced
its previously verified Wasm byte for byte. Only this issue's seven source
files differ in the candidate. The optimized module grew by 351 bytes, from
2,747,844 to 2,748,195 bytes. These figures describe the staged full compiler,
not an isolated helper benchmark or the main branch alone.

On 2026-12-06, Node 25.9.0 / V8 14.1.146.11-node.25 on Apple M5 Max ran
four independent processes. Each warmed every variant for 80 complete parses,
then ran 24 rotated blocks with the resident input. Two controls loaded the
same bytes. Ratios use the geometric mean of their paired times.

| Workload | Median paired thread CPU change | Median paired elapsed change |
| --- | ---: | ---: |
| Acorn full self-parse | -1.50% | -1.52% |
| Deno core full parse | -0.10% | -0.55% |

Acorn's per-process CPU medians were -0.37%, -1.60%, -1.13%, and -2.97%.
Deno's signs were mixed, so it establishes no repeatable gain. The median
single-block spread between identical controls was 2.57% for Acorn and 2.59%
for Deno. Acorn's absolute medians were 59.85 ms of parser-thread CPU versus
5.05 ms on native V8 in this series. Thread CPU excludes time descheduled but
does not eliminate cache, memory-bandwidth, or processor-frequency effects.
The broader goal of beating V8 remains incomplete. The separately measured
call-protocol shortcut is not included in this source change.

## Independent review

The reviewer approved correctness and code quality after the shared bucket
key was reduced to one nonempty-word check and the layout constants were
shared. An independent no-import Prepared fixture exercised all four
thresholds, bucket and FNV collisions, empty and duplicate alternatives,
Unicode/escaped/flag fallback, full-match captures, custom exec order, and
observable or throwing lastIndex conversion. Instrumented generated Wasm
observed nine eligible Boolean calls reusing the empty capture singleton and
seven bucket lookups, including exec calls retaining actual captures.
Eighteen affected legacy instruction/local comparisons were identical.

The permanent fixture checks captured text by exact equality plus match index
and capture-array length. The earlier synthetic `m[0].length` expression
trapped on the exact parent as well; this optimization does not repair that
separate dynamic projection defect.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7897 (`0b1f84cc95`, 2026-12-08).
