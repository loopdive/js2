---
id: 9865
title: "Check matching proxy trap values without constructing descriptors"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
language_feature: proxy
goal: npm-library-support
related: [8039, 9082, 9153, 9846]
---

# Check matching proxy trap values without constructing descriptors

CPU profiles of scoped Lit updates on 611d14cef17fc with the scoped
walker, request decoder and compact compiler changes show the program
materializing descriptor objects to check get traps. These objects and
their fields are unobservable when the underlying property is ordinary
data and the trap returned its actual value.

## Implementation Plan

Use one post-trap check in src/ir/program/dynamic-proxy.ts for get and
successful set. Reuse the guarded own data probe and SameValue. Never
treat the null miss marker as a match. Keep the existing full descriptor
check for all other cases, including accessor and nested proxy targets.
Avoid new runtime declarations, duplicate descriptor logic and any
dependency on a package or a property name. Share the negated SameValue
sequence already repeated in fixedProperty and checkLockedPrototype.

Exercise post-trap redefinition, descriptor side effects, accessor
absence, NaN, signed zeros, symbols and false set results on both targets
against JavaScript. Check the generated calls. Compare test262 Proxy
verdicts. Count descriptor builds separately from measurements of real
Lit updates using V8 and matching O4 programs on both backends.

## Results on 2026-12-26

With Node 25.9.0, lit-html 3.3.3 updated an attribute and a text node in
jsdom. Four processes alternated build order and rotated the lanes in
each batch. Each discarded 30 batches and timed 60 batches of 256
updates. Each checked node identity, 512 mutation records with their old
values, markup and checksums. The element case also checked its sibling.

Median warm microseconds per update. Savings are medians of the 240
paired time reductions on each target.

| DOM and control | V8 | WasmGC before → after | Linear before → after |
| --- | ---: | ---: | ---: |
| Document on 611d14cef17fc | 0.670 | 5.040 → 4.670 (6.55%) | 4.237 → 3.986 (5.65%) |
| Document with pending page work | 0.674 | 4.304 → 4.028 (6.20%) | 3.613 → 3.365 (6.74%) |
| Element with pending page work | 0.819 | 4.948 → 4.669 (6.13%) | 4.247 → 3.993 (6.20%) |

The last two rows apply the same change to the combined scoped walker
(16865a5781e4), decoder (f2ba32b9de49) and page library (5bbe4a5ba314).
The first row uses the driver in benchmarks/lit-render.mjs on main.
The element case requires the scoped walker. The direct compiler's
program failed to link on the page adapter. It imports separate
TreeWalker_set_currentNode and TreeWalker_nextNode functions.

| Document on main | Compile ms | O4 ms | Bytes | Module ms | Init ms | First render ms | Empty batch µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC before | 9705 | 2592 | 992369 | 2.49 | 15.36 | 17.27 | 0.69 |
| WasmGC after | 8532 | 2225 | 992545 | 2.30 | 15.15 | 18.59 | 0.64 |
| Linear before | 9447 | 2476 | 1204486 | 1.15 | 11.08 | 15.47 | 0.68 |
| Linear after | 8568 | 2620 | 1204675 | 1.08 | 10.87 | 12.34 | 0.75 |

Compile and optimization are single builds retaining names. Module
construction uses saved bytes. V8 imported the driver in 3.63 ms, first
rendered in 3.07 ms and took 0.45 µs per empty batch. Startup varied.
The optimized modules grew by 176 and 189 bytes.

On separately instrumented copies of the combined document builds,
descriptor queries fell from five to three per update and dynamic
data definitions from eight to zero. All 3840 numeric exchanges and
replies for 768 page requests matched on each target. The remaining
three queries still use the descriptor path.

The generated get and set each probe own data and compare SameValue
before their first descriptor call. Both lacked this sequence on main.

All 30 tests in five focused suites passed. The Node oracle also
rejected a deliberately wrong output on both Prepared backends.
TypeScript, Biome and Prettier passed. The independent review found
no blocking defects. The static check now distinguishes a forwarding
probe by requiring SameValue between the probe and descriptor lookup.
