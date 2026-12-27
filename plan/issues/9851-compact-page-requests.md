---
id: 9851
title: "Avoid temporary arrays in compiled page requests"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
related: [9449, 9817, 9825, 9846]
---

# Avoid temporary arrays in compiled page requests

A warmed Lit update makes three page requests. The earlier Linear trace
of the request library recorded twelve dynamic length accesses in exchange.
Even a read without arguments visits temporary arrays, including one for
pending text identifiers when the receiver already knows every string.

## Implementation Plan

Use the shared generated JavaScript in src/ir-option/page-library.ts
and its consumers in src/ir-option/page-classes.ts. Both generators
should use the same zero- and one-value helpers for member access,
class probes and callbacks. Keep the two startup global initializers
on the existing interface because the React suite work changes both.
A trial merge of the two patches must be conflict-free.
Keep a single request start and reply decoder. Avoid empty and one-item
payload arrays where the library knows the request arity. Keep list
serialization for arbitrary arguments. Convert method arguments in the
private rest array before opening the request. Byte buffers and views
must retain their identity when a reply writes bytes back. Defer
allocation of the pending text list until a short string needs an identifier. Keep the
list local across a call back into the program. Preserve the existing
serialization order, error handling and text acknowledgement rules.

Compare changes alone and in combination with the same pinned rendering
driver, checksum, previous text and attribute values, and node identity.
Use both Prepared backends and native JS. Check reentry, exceptions, zero
arguments, undefined as a value and new and repeated text. Keep the page
ABI and host unchanged. No package check or backend-specific lowering.

## Results on 2026-12-26

With the updated page host on main 611d14cef17fc, the Lit 3.3.3 update
took 7.79% less time on WasmGC and 6.58% less on Linear. The first
render was slower. These numbers cover one full-document workload.

| Target | Base µs | Combined µs | Faster pairs | Speed vs V8 |
| --- | ---: | ---: | ---: | ---: |
| WasmGC | 5.020 | 4.669 | 331/360 | 0.146× |
| Linear | 4.218 | 3.920 | 347/360 | 0.172× |
| Native JS on V8 | 0.673 | — | — | 1.000× |

The driver in `benchmarks/lit-render.mjs` changes the text and data
attribute of an existing paragraph in jsdom. Node 25.9.0, Prepared IR
at O4. For the paired comparison I kept Wasm names, saved each binary
and loaded the variants into the same benchmark process. Six fresh
processes alternated the order of the variants. Each rotated and
reversed lanes over 30 warmup and 60 measured batches of 256 updates.
Each process had a lower warm median on both targets. Time saved and
speed use the median of paired ratios.

| Build | Compiler ms | O4 ms | Named bytes | Module ms | Init ms | First render ms | Empty batch µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC base | 8368 | 2188 | 992369 | 2.36 | 15.14 | 17.13 | 0.40 |
| WasmGC combined | 7967 | 2034 | 989305 | 2.33 | 14.77 | 18.05 | 0.43 |
| Linear base | 8454 | 2516 | 1204486 | 1.11 | 10.66 | 11.43 | 0.50 |
| Linear combined | 8228 | 2344 | 1201889 | 1.14 | 10.30 | 13.85 | 0.48 |

Compiler and optimizer times are single builds. Module construction uses
the saved binary. V8 imported the driver in 3.35 ms, first rendered in
3.18 ms and took 0.30 µs per empty batch. Startup varied across runs.
No startup or memory savings claimed.

Each variant checked the 512 previous values, node identity, markup
and checksum. Separately instrumented copies had identical sequences
of 3840 numeric exchanges and replies over 768 requests in one warm
batch on each target. Generic object reads fell from 80 to 70 per
update and proxy checks from 229 to 215.

In a separate six-process run on 59b09226d362e, reusing the rest array
alone saved 3.29% on WasmGC and 5.21% on Linear. The combination saved
5.75% and 7.05% there. A separate two-argument specialization gave
similar warm times with larger modules. The direct legacy build
requested TreeWalker_set_currentNode and TreeWalker_nextNode outside this
page ABI and failed to link.
