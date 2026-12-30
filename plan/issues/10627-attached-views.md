---
id: 10627
title: Avoid detached buffer tests for numeric reads from permanently attached views
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

A dynamic read from a Uint8Array checks the buffer's data pointer on
every iteration even when the program cannot detach the buffer. In a
native diagnostic, a plain reader requested neither detachment contract,
while transfer and the test harness requested their respective contracts.

- Use the existing realm reservations in native-realm-buffers.ts to exclude
  detachment only when neither transfer nor explicit detachment is available.
  Keep the whole runtime conservative.
- In realm-typed-array-bodies.ts use the existing optional validity test
  of missPast. Keep a single place for the live window check, retain all
  byte bounds, widths and fallbacks and avoid a second element dispatcher.
- Verify emitted reads and observable values with and without transfer,
  explicit detachment, varying windows and nonzero offsets. Compare native
  loops with main, Node and compiled Bun on identical data.

The first comparison saved time in five of six cases, but a mix of
in-bounds reads and misses cost 2.9% more. To avoid a different validity
test on fallback, compare that prototype with putting the proof in
realm-buffer-bodies.ts at viewOutOfBounds. Reuse the transfer selection
from reservation, and give the live byte length precedence for a varying
view. Cover the general element read as well as the numeric probe.

## Result

The shared validity test skips the backing buffer lookup only after
checking whether the realm computes the current byte length. It keeps
both detachment mechanisms and reuses the transfer contract selection.
No buffer operation or element type is removed. Tests check the dynamic
getter's actual call, both readers, and results after transfer, explicit
detachment and shrinkage without transfer.

On macOS ARM64, 40 paired native runs per case with two million reads
after eight million warmup iterations saved 16.7% on Uint8Array and 11.0%
on a 4 KiB offset view against 4a9ccc2931. The shared version saved 1.3%
on the outside case. Repeating against 1f4adbe5fb plus the integer changes
from c169fa8339 saved 17.1%, 11.3% and 6.1% respectively. The shared
version won 208 of 240 pairs in that repeat, including both array mixes
and Uint32Array. V8 still led all six, compiled Bun five of six.

Two known failures in the resizable buffer suite reproduce on the
unmodified 4a9ccc2931 base. They concern DataView length changes and
construction with a prototype getter. The isolated shrink test passes.
