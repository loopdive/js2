---
id: 10418
title: Reduce repeated object work in standalone string edits
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
---

## Problem

After #10400, a loop using a temporary class instance still creates a
function on every iteration to construct the instance and call its methods.
The wrapper returns the length as a boxed number that the caller unboxes.

## Implementation Plan

On 2026-12-28 at 6babacd80e9743, the unchanged magic-string 1.5.3
standalone-dynamic driver with Node 25.9.0 measured 29.15 ns per edit in
WasmGC and 2.49 ns in Node over nine alternating rounds. The O4 module
(403,219 bytes) creates a function object and metadata per iteration and
dispatches the call. The Prepared body already calls the constructor and
two methods directly, then boxes the length for its immediate caller to
unbox. The existing callback pass only copies leaves of at most eight
instructions. A diagnostic IR dump reproduced both raw and O4 module
hashes on this revision.

- Investigate the existing callback pass in
  `src/ir/passes/inline-callbacks.ts`. Check where a fresh fixed-arity
  closure with a local construction can be copied without any frame
  dependence. Keep its effects in evaluation order and keep the original
  call if the signature, receiver, captures or other state are uncertain.
- Reuse the current call-edge proof, budget, copier, record elimination
  and allocation tracking. Share eligibility checks rather than adding
  a second source recognizer, dispatcher or copier.
- In `src/ir/passes/scalar-records.ts`, reuse the current closure escape
  check for the form of function initialization that also records the
  source text. An observed or mutated function must retain its identity,
  its properties and its source. Account for the size effect separately.
- In `tests/issue-10418-scalar-edits.test.ts` compare both native
  backends with Node for effects, captures, arguments and exceptions.
  Check which calls and allocations remain. Compare O4 bytes and warm
  times independently against the untouched baseline with identical
  inputs. Keep the change only with a measured gain.

## Results

The callback pass recognizes local constructor wrappers using the existing
fixed-signature and capture checks. The eight-instruction limit stays in
place for other leaves. A wrapper with a top-level `class.new` may use
the existing 64-instruction budget for the caller. The shared eligibility
check inspects nested instructions for uses of the function itself and
reads of the dispatcher's frame. The existing copier keeps argument
evaluation and method effects in order, and forks the allocation sites.

For magic-string the loop lost its `ref.func`, function object,
`js.object.init-source-function`, indirect call and conversion of the
result back to a number. The same escape check that guards the removal
of `js.object.init-function` now guards removal of the initializer with
source text. Compared with inlining alone, this saved 72 O4 bytes. In
a separate 216-pair comparison the median CPU change was −0.82% with
119 wins. This does not establish a separate speed gain.

On Darwin arm64, six fresh Node 25.9.0 processes each ran the unchanged
standalone-dynamic driver in all six orders with 12 warm-up and 36
measured groups. Each group used the same runtime seed for Node and
both O4 modules and either 150,000 or 150,001 operations. Both modules
had zero imports, passed all three API cases and matched Node on 35
additional batch and seed combinations and every timed checksum.

| Runtime | Median thread CPU per edit | Median wall time per edit | Raw bytes | O4 bytes |
| --- | ---: | ---: | ---: | ---: |
| 6babacd80e9743 | 49.51 ns | 57.62 ns | 577,951 | 403,219 |
| With this change | 37.88 ns | 43.54 ns | 577,873 | 403,133 |
| Node | 3.76 ns | 4.49 ns | — | — |

The median paired reduction was 25.79% for thread CPU (191/216 faster)
and 25.87% for wall time (183/216 faster). The six process medians
improved by 18.8–33.3% in wall time under varying host load. The median
of the paired speed ratios rose from 0.073× to 0.098× Node. The editor
still needs its own struct and the constructor, append and string
conversion still run.

The driver recorded one build per version under different load. Cold
times include package and driver loading and the first call, measured
separately as medians over nine fresh processes. These figures are
separate from the paired warm comparison and do not establish a change
in compile time.

| Phase | 6babacd80e9743 | With this change |
| --- | ---: | ---: |
| Prepared compile | 4,613 ms | 7,784 ms |
| Binaryen O4 | 3,083 ms | 5,299 ms |
| Wasm module compile | 1.55 ms | 2.80 ms |
| Instantiation | 1.66 ms | 3.61 ms |
| First call after instantiation | 0.35 ms | 0.32 ms |
| Cold total, Wasm | 3.93 ms | 6.43 ms |
| Cold total, Node | 1.03 ms | 1.13 ms |

O4 SHA-256 before and after

- `e43942ab0310b733f362e6c711af8d9b0a64d69349aa75ed23513858780cf197`
- `e10cbd0ca7e6160df6a1c8740613e98e959f1cbc069b081e72feb032f5081c7c`

With `IR_VERIFY_ALLOC=1`, one worker passed 83 tests in #8530, #9805,
#9936 and #10418. The final #10418 suite passed all 18 tests, including
four extra checks from review. The WasmGC and Linear results match Node
for construction, captures, shadowing, a throwing outer argument, `this`,
`arguments`, `new.target` and an escaping function whose identity, source,
arity and aliased writes are observable. The WasmGC checks also use the
shared WAT reader to verify which function references must remain.

The two new programs exercise copies whose function references disappear
on WasmGC. A method argument increments a counter and then throws on its
third evaluation inside the callback. The caller catches the value and
reads the counter on every iteration. The other program keeps consecutive
instances alive across calls, mutates one through an alias and checks both
the reference identity and the independent field values.
