---
id: 10359
title: "Lower constant keys in immediate chains and reuse ordinary data probes"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [10322, 10313]
---

## Problem

The dynamic color-name driver reads a row by a runtime string and then
reads a fixed index. The final index keeps the entire immediate arrow
call in the loop. The similar eslint-visitor-keys driver uses a named
length instead and avoids the closure. On e42aaad2ed the two native
drivers took 30.97 and 13.48 ms per million iterations respectively,
compared with 7.87 and 7.75 ms for Bun AOT and 32.50 and 27.34 ms
for Node. The comparison includes dynamic key selection.

## Implementation Plan

- Extend immediateMemberRead in src/ir/functions/immediate-member-reads.ts
  to describe a named member, a literal string or numeric key, and a
  parameter key in one representation. Use dynamicMemberRead for every
  Get, including the existing namespace binding and sealed-site handling.
  Preserve argument order and reject computed expressions with effects.
- Check whether consecutive ordinary own-data reads can share the
  existing descriptor probes in the program lowering. Use only a
  successful data read and resume at the first unhandled step. Keep
  prototypes, proxies, getters, misses and exceptions observable.
- Verify closure removal and forced fallback, differential execution
  against JS, two standalone targets and unchanged npm drivers. Avoid
  a second key converter or descriptor lookup implementation. Compare
  the native result with a same-parent build and both other engines.

## Experiment plan

For two adjacent reads with a dynamic string and a fixed key, test
retaining a few proven results in the current activation. Reuse
buildOrdinaryOwnDataAccess in ordinary-data-groups.ts for a stricter
read. Both own entries must be data properties that cannot be changed
or reconfigured. Reject tombstones, accessors and module bindings.
Keep the existing null miss and compare the actual receiver and key.
Never repeat observable work on the fallback. Require a measured gain
before retaining the extra checks or any runtime declarations.

## Selection strategy

An initial prototype checked up to four previously seen string keys on
each iteration. In the first local WasmGC comparison on color-name it
took about 14 ns per iteration. Using the original numeric position of
a proven literal choice took about 8 ns. Keep only the second approach.
Recover the position from the exact comparisons of a sealed selection,
or record the mapping when the literal read is lowered. Admit only
single-use links in a counted loop. Keep the receiver and one result
per position in activation-local slots and clear the slots on a change
of receiver. Preserve ordinary reads for all misses, including null.

## Results

The immediate-call proof now describes all constant member steps the
same way. The pair optimization reuses the ordinary own-data reader
with a stricter descriptor mask. It checks both entries on the first
read of each position. One failed probe disables reuse at that site
until the next call. The original two Gets perform every fallback.

The source object scan counts potential freeze and descriptor calls.
Fewer than two skips the extra code. This is only a cost estimate.
The runtime checks still own correctness if those calls are unrelated,
aliased, conditional or shadowed. Plain and shallow-frozen control
tables emitted byte-identical WasmGC and linear modules to the parent.

Local arm64 comparison on 2026-12-28 at 11:38 CET, c2446d070c and
this change. The npm standalone-dynamic drivers rotate three keys
with (seed + index) % 3. color-name 2.1.1 reads the first channel for
blue, orange and gray. eslint-visitor-keys 5.0.1 reads KEYS[name].length
for Identifier, BinaryExpression and CallExpression. All checksums and
warm-up results agreed. Median loop milliseconds for a million calls
after 1,000 warm-up calls. Twelve fresh processes per build after a
discarded round with order rotated and seed changed between rounds.

| Driver | js2 --native parent | js2 --native new | Node 24.24.0 | Bun 1.5.0 compile |
| --- | ---: | ---: | ---: | ---: |
| color-name | 28.519 | 4.719 | 29.961 | 6.838 |
| eslint-visitor-keys | 12.639 | 4.651 | 25.913 | 7.170 |

Each new native program won all twelve paired comparisons against
both engines. A separate zero-iteration process measurement including
launch and exit gave 6.692 and 6.226 ms for the new native programs,
16.377 and 17.568 ms for Bun and 48.779 and 50.481 ms for Node.
Background validation was running. These figures describe just the
two access patterns and exclude compilation.

Prepared -O4 modules measured in Node with thread CPU time, ten warm-up
rounds then 61 rotating rounds of 24,000 or 24,001 calls. Median ns per
iteration, with each result checked against JavaScript.

| Driver | WasmGC parent | WasmGC new | Linear parent | Linear new |
| --- | ---: | ---: | ---: | ---: |
| color-name | 16.79 | 7.62 | 22.71 | 9.75 |
| eslint-visitor-keys | 14.58 | 7.29 | 14.21 | 9.79 |

## Verification

The 56 immediate-read and fixed-pair tests passed with IR_VERIFY_ALLOC.
They exercise owner changes, nonuniform choices, writable and
configurable descriptors, observable getters, proxies, holes, null,
exceptions and forced misses. Five loop variants that install a
descriptor method with `{get(){...}}` also trap on the unchanged
parent under WasmGC. The redefinition tests use named getter
functions. The separate object getter and proxy tests use method syntax.

## Integration follow-up, 2026-12-29

Keep the immediate method call introduced on main. Preserve its original
receiver and argument evaluation order before applying literal or indexed
reads to the result. Add a combined getter, method and literal-tail case
to the existing immediate read suite.
