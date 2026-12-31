---
id: 9911
title: "Reduce allocation when a program calls its page"
status: done
completed: 2026-12-27
updated: 2026-12-27
created: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: runtime
goal: npm-library-support
related: [9449, 9817, 9825, 9846, 9880]
---

# Reduce allocation when a program calls its page

The page adapter decodes each request and encodes a reply one number at
a time. The previous Lit measurement counted 15 crossings per update.
Which costs can be removed while keeping the same imports and wire data?

## Implementation Plan

- On main 52480f737dd96, capture the requests and replies of real
  lit-html updates. Separate adapter costs from the generated program
  by replaying the recorded answers in a diagnostic only.
- Compare bounded reuse of numeric storage, direct construction of short
  requests in src/runtime/page-line.ts and lazy byte writeback in
  src/runtime/page-host.ts. Keep only changes supported by measurements.
- Preserve interrupted messages, nested calls, exceptions, text
  acknowledgement, byte positions, permission checks and the lifetime
  of decoded requests. Add regression tests for retained and mixed data.
- Quality criterion: one codec and one dispatch implementation for both
  targets. No package or DOM-method checks, new imports, unbounded
  retained storage or parallel protocol. Check integration with the
  overlapping React branches.
- Measure both root modes with the pinned Lit benchmark, the same O4
  modules and native JS in rotating order. Verify all mutations, sums,
  node identity, markup and the outside sibling. Check direct Wasm linkage.

## Results on main 52480f737dd96, 2026-12-27

A warm lit-html 3.3.3 update makes three requests. It calls setAttribute,
reads nextSibling and writes data. Together these use 15 numeric crossings.
On both targets, every number in 3,840 request/response pairs matched
the parent in a 256-update batch on each root. The change builds short
tuples at their final length and uses one tag mapping for scalar replies
and nested values. Each request owns its arguments across reentry.

With an element root, serving recorded answers took 1.98 µs per update
on WasmGC and 1.67 µs on linear memory. Replaying decoded requests on the
page took 1.36 and 1.47 µs. Replaying numeric requests including decoding
and encoding took 1.69 and 1.85 µs. These diagnostic times overlap.
A recording cannot validate a render or replace the full comparison.

Reusing a mutable array was slower. Copying bytes in a loop saved a
temporary array but slowed 4 KiB payloads. Both experiments were dropped.
Changes to writeback and receiver lookup in page-host.ts overlapped
three active React branches. Only page-line.ts changed in the runtime.
The three-way file merges with 9592, 9643 and 9647 were clean.

## Measurement

Used benchmarks/lit-render.mjs with parent and changed page adapters
in separate jsdom pages in one process. Node 25.9.0. Six processes per
root with alternating setup order, rotating execution order, 30 warmup
and 60 measured batches of 256 updates each. Each lane checked all 512
observed mutations in a validation batch. Checks for markup, node identity,
checksum and the element's outside sibling ran throughout.

Both page adapters instantiated the same O4 modules. Compilation took
7,517 ms plus 1,978 ms for O4 on WasmGC (937,776 bytes) and 7,523 ms
plus 2,430 ms on linear memory (1,184,184 bytes). The old direct compiler
took 2,316 ms (526,113 bytes). Its TreeWalker_set_currentNode and
TreeWalker_nextNode imports cannot link against page@1 alone.

Median warm µs per update. Savings and speed use paired samples.

| Root | Native JS | Target | Parent | Changed | Saved | V8 speed |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| Element | 0.796 | WasmGC | 4.400 | 4.314 | 1.76% | 0.185× |
| Element | 0.796 | Linear | 3.864 | 3.773 | 2.15% | 0.211× |
| Document | 0.648 | WasmGC | 3.853 | 3.740 | 2.67% | 0.173× |
| Document | 0.648 | Linear | 3.286 | 3.219 | 2.15% | 0.202× |

Median setup by phase, parent → changed. Module construction can use
V8's code cache. The native lane measures import. The empty call measures
a zero-update batch. The first render includes template preparation.

| Root | Target | Module or import ms | Init ms | First render ms | Empty µs |
| --- | --- | ---: | ---: | ---: | ---: |
| Element | V8 | 3.05 | — | 2.07 | 0.094 |
| Element | WasmGC | 1.66 → 1.71 | 9.45 → 7.77 | 7.63 → 7.90 | 0.135 → 0.125 |
| Element | Linear | 0.59 → 0.60 | 5.12 → 5.20 | 5.95 → 6.12 | 0.167 → 0.167 |
| Document | V8 | 3.04 | — | 2.73 | 0.094 |
| Document | WasmGC | 1.95 → 1.69 | 7.72 → 7.64 | 7.67 → 8.13 | 0.125 → 0.125 |
| Document | Linear | 0.56 → 0.57 | 5.17 → 5.22 | 6.04 → 6.09 | 0.125 → 0.125 |

Every process had a positive median paired warm saving. First-render
medians rose by 0.05–0.46 ms. Six first renders per lane do not establish
a startup improvement. No retained-memory saving was measured.
