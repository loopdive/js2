---
id: 10329
title: "Specialize dynamic scans of strings and dense arrays"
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
related: [9133, 10313]
---

## Problem

A counted loop over a string or an array repeatedly dispatches length,
element access and strict comparison. The mixed scanner trails V8 on
both standalone targets. A primitive string has an immutable length and
each in-bounds indexed read returns exactly one UTF-16 code unit.

## Implementation Plan

Guard the receiver once, keep the full ordinary loop for other values,
and compare native units directly when the index is in bounds. Preserve
visits, mutations, proxies and null errors. Test both targets against JS
and compare unchanged source against the parent.

## Implementation

Separate the loop proof from emission. Look for an unmodified dynamic
parameter, a unit step, and strict comparisons of an indexed element to
a single UTF-16 unit. Check both operand orders and the uses of every
eliminated value. Reject a saved index from outside the body. Restrict
copies to small scalar bodies. Keep the index and accumulator in their
existing slots, including on an early return.

After initialization, check the numeric index by an exact round trip.
On a primitive string, flatten once and read one unsigned unit per pass.
The index starts nonnegative, advances only by one, and is bounded by the
immutable length. No JS method lookup is introduced.

On a dense array, compare only single-unit string elements. Other
elements never match. A null carrier can also mean a hole. Resume at
the original condition and current index before any effects of that
iteration. Arrays without dense storage, proxies and other receivers
use the original member operations. Forced misses suppress both copies.

## Reproduction

Compile each module with typedEntryProgram and compilePreparedBenchmark
at -O4 for standalone and linear. Use the same source directly on Node.
The first driver mixes two strings and an array. Invoke the second with
kind 0 for strings and kind 2 for arrays. The sources are microbenchmarks.

```js
function stars(s) { var n = 0; for (var i = 0; i < s.length; i++) if (s[i] === "*") n++; return n; }
const rows=["a*b**efghijklmn*opqr", "*bcdefghijklmnopqrs*", ["a","*","b","*"]];
export function run(n,seed) {
 let s=0;
 for(let i=0;i<n;i++) s+=Number(stars(rows[(seed+i)%3]));
 return s;
}
```

```js
function separators(input) {
 let n=0;
 for(let i=0;i<input.length;i++) if(input[i]===":" || input[i]===";") n++;
 return n;
}
const entries=["a;b:cdé;ab😄;ac:d;yz;ab:cdé;ab😄;ac:d;yz;", "bc:ax;42;wxy:y;z:;d;abc12345:/mnop:", ["a",";",":","é","😄",";","a","b",":","c",";","x"], ["a",":","b",";","c","x","y",";","z"]];
export function run(n,seed,kind) {
 let count=0;
 for(let i=0;i<n;i++) count+=Number(separators(entries[(seed+i)%2+kind]));
 return count;
}
```

## Results

Parent 66136f2931, Darwin arm64, Node 24.24.0, V8 13.6.233.17-node.66.
Thread CPU ns per scan including input selection, excluding compilation
and startup. Median of nine fresh process medians per workload, rotating
JS and both builds of both targets. Ten warmups then 61 batches alternating
2,400 and 2,401 iterations with seed (batch + 15) * 31, beginning at batch
-10 for warmup. All results checked against JS. Each driver was identical
between the three implementations.

| Workload | Node JS | WasmGC parent → new | Linear parent → new |
| --- | ---: | ---: | ---: |
| Mixed | 104.17 | 260.31 → 42.92 | 239.07 → 42.92 |
| Two separators, strings | 86.25 | 1126.20 → 68.72 | 1072.89 → 75.42 |
| Two separators, arrays | 15.42 | 228.33 → 90.42 | 235.32 → 89.17 |

In each of the nine processes both targets beat JS for the first two
rows and lost on arrays. The array arm still checks each dense element
and its string tag and length. WasmGC and linear grew by 474 and 593
bytes for mixed input and 502 and 616 bytes for two separators.

## Checks

Both targets passed against JS on empty strings, ropes, slices, surrogate
pairs and lone surrogates, fractional and negative starts, short circuit,
reversed comparisons, early return, mutation, proxy traps, holes, inherited
getters, null, frozen and boxed values. Checked the prepared loops with
and without forced misses. Built the timed binaries with IR_VERIFY_ALLOC=1.
