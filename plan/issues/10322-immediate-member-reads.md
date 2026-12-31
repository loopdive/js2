---
id: 10322
title: "Lower immediate arrow member reads with evaluated arguments"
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
related: [9805, 10320]
---

## Problem

The standalone-dynamic eslint-visitor-keys workload makes a new arrow
for every call. Its body reads a named member, an indexed member and
a length. With the namespace passed through a parameter the program
materializes the closure, invokes the dispatcher and reads an export
via a namespace object. A local control with the same keys takes about
49 ns on WasmGC, compared to 29 ns with a direct read.

## Implementation Plan

Recognize parameter-only member chains in an immediately invoked
expression-bodied arrow in the prepared value-call lowering. Keep the
proof separate from emission and reuse the dynamic Get and guarded
computed-key paths. Prove the whole shape before lowering any operand.
Evaluate every argument in order before taking any member. Reuse an
existing namespace binding read if the original argument names a
namespace and the first property resolves. Preserve live exports and
TDZ checks. Keep default, spread, async and optional cases generic.

Compare Node with both backends, including effects in unused arguments,
key conversion, accessors, proxies and live bindings. Verify the call
disappears, check other kinds of call still work, and measure unchanged
package drivers against the parent. Keep the call dispatcher and general
inliner unchanged.

The compiled driver also allocates a fresh sealed vector each time it
chooses a key. Measure selecting the value directly for a proven literal
of up to four strings with a numeric index. Use the existing array facts
for absence of prototype effects and preserve undefined out of range.

At shared read sites where only strings and undefined can reach the
key, try the existing own-data probe before entering numeric dispatch.
It still checks the receiver, actual key and descriptor. Guarded reads
and misses take the original path.

## Results

The member chain uses the existing dynamic and sealed reads, with the
already evaluated key. Namespace resolution takes the original receiver
and property name from their respective source sites. The live binding
still uses the existing guarded read for module globals. The module
callee check moved next to the other dynamic call decisions.

Diagnostic variants measured roughly 41 ns for removing the call alone,
29 ns with a direct live binding and 19 ns with direct string selection
on WasmGC. The final string probe also improved four of five paired
WasmGC medians and all five linear medians against selection alone.

The unchanged eslint-visitor-keys 5.0.1 standalone-dynamic driver on
Darwin arm64 and Node 24.24.0, prepared -O4, five fresh processes.
Each rotated main 052a1eb43d and this branch on both targets alongside
JS. Ten warmup batches, 61 timed batches with varying seeds and
alternating 24000 and 24001 iterations. Every checksum matched JS.
Medians of process medians, in thread CPU ns per iteration. Startup,
module initialization and compilation are excluded.

| Engine | Main | This branch | Bytes before this change → after |
| --- | ---: | ---: | ---: |
| WasmGC | 59.25 | 18.17 | 167165 → 105575 |
| Linear | 57.50 | 20.71 | 266888 → 265990 |
| V8 JS | 24.96 | 24.96 | |

Both targets beat JS in all five processes for this workload. The
color-name driver and private table loops emitted identical binaries
to 8c162d363b. These measurements do not establish an overall engine
ranking.

## Checks

Both targets passed the new tests and the local callback, namespace and
import binding suites (60 tests). TS7 and the 16 quality checks passed.
A separate check of a computed "constructor" on an empty object returned
undefined with guardKeys enabled. With guardKeys disabled this minimal
program aborts on main, on the new path and with every probe forced to
miss. That unsupported built-in read remains a separate limitation.
