---
id: 9846
title: "Run Lit updates within a page element and measure traversal costs"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
task_type: performance
area: runtime
goal: npm-library-support
related: [9168, 9817, 9822, 9825]
---

# Run Lit updates within a page element and measure traversal costs

On main 59b09226d362e the Lit 3.3.3 benchmark renders on a full document.
With an element root, both Prepared backends fail at createTreeWalker.
Passing the virtual document to the native method fails the Node check.
Using the mount reaches a missing importNode. Forwarding that too reaches
the reset of currentNode to the virtual document. A local diagnostic with
all three translations passed the 256-update check on both backends.

## Implementation Plan

- In src/runtime/page-host.ts keep the whole document and supplied mocks intact.
  Use src/runtime/page-document.ts to adapt a scoped document and a native
  TreeWalker. Use the actual root for traversal and the document identity for
  the program. Reuse the page's DomSubtree and recheck nodes after moves.
  Keep native filters, fragment traversal, copying and invalid argument errors.
  No new wire values, request types, package recognition or general page access.
- Compare the parent walks in src/runtime/dom-containment.ts on the hot path
  with the current containment rule. Eliminate redundant work only where the
  full walk to the supplied root proves the same result. Never cache reachability.
- Extend benchmarks/lit-render.mjs using benchmarks/page.ts and the pinned
  package. Compare identical modules on the same updates, measure native JS,
  module construction, initialization, first render, empty calls and warm time.
  Check node identity, mutations, checksum and an outside sibling. Preserve
  the existing document measurement. Cover both Prepared backends, moves,
  filters and shadow roots in tests/issue-9846-scoped-tree-walkers.test.ts.
- Quality criterion: one source for the document classification, one movement guard for all seven directions, and no new test-only switch in the runtime.

## Implementation and results

The page adapter maps the virtual document to its mount only when crossing
into the native walker. It preserves the identity the program set. It checks
the current position before moving, rejects outside candidates before calling
a filter and checks the result again in case the filter moved the node.
The program can reset a cursor to the document after traversing an imported
fragment. The page can still move a retained node out of reach.

DomSubtree recognizes a document once from its node type. A walk reaching
an element or shadow root can stop there. Only misses need to find the
tree above the mount. The adapter keeps no reachability result across calls.

Run `node --import tsx benchmarks/lit-render.mjs --element` with Node
25.9.0. Omit the option for a whole document. Lit 3.3.3 updates one paragraph
in jsdom. The benchmark checks the previous values of 256 attributes and
256 text nodes, paragraph identity, final markup and checksum. The scoped
run also checks an outside sibling.

On 2026-12-26, compare the original holds method from 59b09226d362e and
the revised method on identical O4 modules and the same adapter. Both sides
include the new walker support because the unmodified element case fails
before rendering. Four processes per root alternated ordering, each with
30 warmup and 60 measured batches of 256 updates per lane. Times below are
median microseconds per update. Savings and speed ratios are paired medians.

| Root | Backend | Original walk | Revised walk | Saved | V8 | V8 speed |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Element | WasmGC | 5.725 | 5.530 | 3.61% | 0.817 | 0.149× |
| Element | Linear | 5.055 | 4.871 | 4.02% | 0.817 | 0.168× |
| Document | WasmGC | 5.112 | 4.942 | 3.24% | 0.660 | 0.134× |
| Document | Linear | 4.402 | 4.246 | 3.50% | 0.660 | 0.155× |

Separate element run with the benchmark as checked in. Times in ms except
the empty batch call. Module construction follows compiler validation.

| Backend | Compile | O4 | Module | Init | First render | Empty µs | Bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 8087 | 2222 | 1.89 | 17.05 | 14.98 | 0.23 | 948931 |
| Linear | 8134 | 2434 | 0.23 | 10.38 | 10.27 | 0.25 | 1158074 |

V8 import took 4.97 ms, first render 2.26 ms and empty call 0.125 µs.
The direct compiler uses separate TreeWalker imports outside this page
adapter. The change leaves the compiler and module format alone.

One traced batch on each Prepared target made 768 page requests in 3840
calls to the exchange. Every update calls setAttribute, reads nextSibling
and writes data. The revised checks read seven parent links per update.
All 164 tests across seven page suites passed after resolving an encoded
space in the child compiler path for two suites. No compiler or test262
verdict changes are claimed.
