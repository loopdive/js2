---
id: 9822
title: "Classify page values once per return to Wasm"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: runtime
language_feature: dom
goal: npm-library-support
related: [9449, 9817]
---

# Classify page values once per return to Wasm

The Lit 3.3.3 template in #9817 updates text and an attribute. Each warm
update crosses the page boundary for setAttribute, nextSibling and data.
The nextSibling result is an existing DOM node. Each conversion asks
for its JavaScript tag up to five times. Checking an existing handle
also reads the tag even when the embedder supplied the entire document.

## Implementation Plan

Use one tag per non-array result in src/runtime/page-host.ts and the
existing classification rules in src/runtime/page-values.ts. Keep array
handling independent of the tag. Check storage access on return, when
the tag is available. Preserve the fresh containment check for every handle,
including moved nodes. Keep the existing page ABI and the shared
adapter for both Prepared targets. Remove redundant type probes and
keep the byte-copy calling convention. Do not retain classifications
between requests or introduce an additional protocol.

Exercise changing tags, lists, errors, byte copies, storage and node
moves. Compare identical Wasm artifacts on the previous and current
page adapters with real updates, DOM identity and mutation oracles.

## Result on 2026-12-26

Compare all four combinations using the Lit 3.3.3 benchmark from
6ba7038686bc1 on Node 25.9.0. Compile the same template with the
compiler from 64ecbe033b5bd. Use one O4 binary per target for all
page adapters on a full jsdom document. Check 256 text and attribute
changes before timing and node identity, markup and sum after each
batch. Rotate lanes and reverse adapter order in alternate processes.
Each of six processes ran 30 warmup and 60 timed batches of 256
updates per variant. Other tests ran concurrently.

| Median µs per warm update | Base | #9822 | #9817 | Both | JS on V8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 6.653 | 6.224 | 5.400 | 5.083 | 0.692 |
| Linear | 5.965 | 5.531 | 4.739 | 4.452 | 0.692 |

Median paired time saved by #9822 was 6.57% on WasmGC and 6.82%
on Linear. On top of #9817 it saved 6.27% and 6.60%. Together the
two changes saved 23.67% and 25.76%, winning 337 and 339 of 360
pairs. All six process medians improved. With earlier binaries from
421c1e7466daf, the combined reductions were 24.02% and 26.01%.

Separate setup observations for #9822 alone, with fresh module
construction measured in ten new processes per target. The other
setup numbers are from one build. The empty call is per batch.

| Target | Compiler ms | O4 ms | Module ms | Init ms | First render ms | Empty µs | Bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 9053 | 1780 | 3.020 | 18.45 | 11.24 | 0.500 | 1012974 |
| Linear | 9398 | 2575 | 1.449 | 12.42 | 17.99 | 0.625 | 1222242 |

V8 import took 5.55 ms, first render 3.29 ms and empty call 0.417 µs.
The direct backend needs TreeWalker imports outside the page ABI.
The request-buffer experiment was slower on both targets and is excluded.

This change leaves the compiler, binary and wire protocol alone. One
helper handles both return bytes and writeback. A tag is local to a
single conversion. A known node tagged as storage still has to pass
the containment check after a move.
