---
id: 10291
title: "Reuse a checked nested integer in dispatch and subsequent comparisons"
status: in-review
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
area: ir
goal: performance
related: [7682, 10290]
---

# #10291 — Reuse a checked nested integer in dispatch and subsequent comparisons

## Problem

The receiver view already proves ownership, but two nested data loads,
a truth test and a representation check remain inside a frequent dispatch.
Subsequent comparisons read and unbox the same integer. An alias, a
callback or a different receiver can invalidate the saved value.

## Implementation Plan

- Extend nested-field-proof.ts to publish a signed word with its active
  view only after checking the actual own data cell. Use the existing
  invalidation on payload, flags, owner and receiver changes.
- In nested-receiver-fields.ts consume the proof at the existing dispatch
  and at direct integer uses. Keep the JavaScript value local live and
  preserve all general paths. Isolate consumer and scratch checks in
  nested-value-consumers.ts in the same backend layer. Register that
  module in the compiler inventory without changing the boundary rules.
- In prepared-nested-cursor.test.ts and prepared-cursor-nested-proof.test.ts
  check exact results, actual hit counters, rejection of changed control
  flow, the signed boundary, alias writes, callbacks and reentry.

## Acceptance criteria

- The compiler derives admission from the existing region operands and
  instruction shapes. No JavaScript property name, value or profile can
  replace a semantic check. The context probe remains observable and the
  miss path preserves the original control flow.
- Code quality. Reuse the same own-data and owner predicates in all three
  probes. Keep consumer matching separate from installation and rewriting.
  Avoid duplicating guards and retire the word with the active view.
- Check emitted work and native code, run the focused tests and measure
  uninstrumented full parses with a separate semantic driver.

## Results

The paired full Acorn 8.16.0 self-parse on the combined development
build took 1.55% less wall time and 1.56% less thread CPU in twelve
groups on ARM64. Eleven groups favored the change. A separate ten-group
comparison measured 1.22% less wall time and 1.39% less CPU, with all
ten groups favoring the change. The effect is small compared with the
variation between individual control processes. The self-parse was
reserved for evaluation. Training used esbuild and Axios.

The profiled O4 module grew from 1,306,303 to 1,310,434 bytes. Separate
instrumentation counted 152,064 fewer descriptor payload loads and
110,174 fewer reference tests. The scanner's sampled TurboFan code
shrank from 22,392 to 22,088 bytes. Across 24 common functions the
instruction area fell by 232 bytes. The corpus driver agreed with V8
on 23 exact ASTs, 41,890 tokens, two API cases, three input replacements
and 361 mutations per stage. Four known Object.setPrototypeOf cases
remain outside that count.
