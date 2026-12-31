---
id: 10626
title: "Compact large nullable reference frames before wrapping a WasmGC command"
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: bugfix
area: compiler
goal: npm-library-support
related: [10402, 10080, 8757]
---

## Problem

The TypeScript 5.9.3 npm command fails during lazy Wasm compilation on
Node 25.7 arm64. In the saved GC output before Binaryen, function 39275
has 7,851 locals. Liftoff emits 100,679,120 bytes of machine code from
1,741,242 bytes and exceeds the limit for one code object. Running with
TurboFan alone produces both reference answers. A command skips startup
evaluation but still needs the reference frame pass used by standalone.

## Implementation Plan

In src/compiler/prepared-lowering.ts reuse compactReferenceFrames for
WASI programs after the linear return and before counting the stack.
Keep the existing thresholds and leave small functions alone. Preserve
the command wrapper, source positions and the alternative linear output.
Exercise the actual command lowering with an oversized function in
tests/issue-10402-large-reference-frames.test.ts. Verify the frame size,
execution across repeated calls and the small-program control. Rebuild
the unchanged TypeScript benchmark and check both answers using stock
Node. Record the emitted size and check the compiled function separately
from timing. Avoid any new pass, command-specific frame logic or flag.

The overlap check found the command fix in the Node Fetch draft
f0c8e8ec23. Start with its four frame changes independently of Fetch.
[Coordination](https://github.com/loopdive/js2/pull/8775#issuecomment-8219544709).

## Review and measurements

The initial minimum in shareLocals still let withOwnLists visit every
function on quick builds. Extract shareFunctionLocals in
src/wasm/physical/shared-locals.ts. Let the existing large-frame pass in
src/wasm/physical/large-reference-frames.ts select functions and supply
the parameter count from its signature index. Only copy a changed body
that does not already have private lists. The mixed command test checks
that disjoint slots in a large function collapse to one and that two
unused slots in its small neighbour stay intact. The separate live
references test exercises both modes and re-enters the wrapped export.

Apple M5 Max, Node 25.7.0. Against 4a9ccc2931, 16 alternating pairs after
four warm-up pairs measured thread CPU in a synthetic command with 1,000
short functions and one with 4,096 disjoint references. The extra slot
analysis costs time in quick lowering alone (12.32 to 14.53 ms). From
lowering through emission, instantiation, startup and the first checked
calls, the median falls from 59.22 to 24.42 ms. The latter varies an
unused constant between pairs. The regular build emits identical bytes.
With just small functions both build modes emit identical bytes to their
respective controls. This measures a compiler fixture, not npm throughput.

## Result

The unmodified [npm program](https://github.com/js-runtimes/js-runtimes.github.io/blob/3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06/fork/bench/programs/typescript.js)
now runs on Node 25.7.0 arm64. The shared WASI build used the regular IR
passes with Binaryen disabled. Both GC and Linear returned 21738 1250570857
on both full calls, each with eight rounds of checking and emitting.
In a separate trace the largest startup function (39316) had 355 locals
and 2,063,863 bytes of Wasm. Liftoff produced 26,245,760 bytes of code.
The GC module was 62,209,514 bytes. The earlier failed module came from
the older npm sweep, so the sizes describe two snapshots. The synthetic
tests above isolate the change on the same base.

Typecheck and all five ratchets passed. Across six related test files,
111 of 112 tests passed. The standalone recursive Proxy handler in
issue-10080-catch-stack-overflow failed with an uncaught RangeError.
An unmodified 4a9ccc2931 control produced the same Wasm stack (001080ca).
