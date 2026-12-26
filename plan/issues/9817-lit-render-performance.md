---
id: 9817
title: "Measure Lit rendering and in-place DOM updates against V8"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: benchmarks
language_feature: dom
goal: npm-library-support
related: [9613, 9800, 9805]
---

# Measure Lit rendering and in-place updates

On 421c1e7466daf, the published Lit 3.3.3 template renders and updates
the same paragraph on both Prepared backends. Timing a directive with
two callbacks cannot tell us how fast the rendered template changes.

## Implementation Plan

Use the pinned browser entry of lit-html on a jsdom document in
benchmarks/lit-render.mjs. Use one driver for V8, WasmGC and Linear.
Reuse the package pin and extraction, the Prepared benchmark compiler
and the existing page adapter in benchmarks/page.ts. Keep page creation,
compilation, initialization, first render and empty calls separate
from steady-state updates. Check text, attributes, DOM identity and
actual mutations outside the timed interval. Rotate measurement order.
Fail on refusals and incorrect DOM results. Verify the previously
reported alias failure against the published package and the upstream
suite. Use the measured costs to select the next optimization.

## Profile and implementation plan for the measured cost

With 10,061 and 10,155 CPU samples on the two Prepared targets,
the page exchange accounted for roughly half the samples. In
src/runtime/dom-containment.ts the bridge built an ancestor array on
every node access, even when the embedder supplied the entire document.

Keep the same reachability test. In a tree with no ancestor above the
supplied root every node either reaches the root or belongs to a
separate tree. Otherwise walk to the root or to the top without
allocating either path. Reuse the captured DOM getters and follow
shadow hosts. Never cache reachability across calls. Test against the
previous definition with detached, attached, moved and shadow nodes.
Compare the same O4 artifacts with both adapters. The new walk should
remove both arrays without adding a host import or a second policy.

## Result

Run `node --import tsx benchmarks/lit-render.mjs`. Each lane renders the
same HTML into its own jsdom document. Before timing, an observer checks
all 256 previous text values and all 256 previous attribute values. Every
timed batch checks the checksum, markup and original node identity.
Compilation, optimization, module construction after validation,
initialization, first render and empty batch calls are reported separately.

On Node 25.9.0, Lit 3.3.3, O4, four processes alternated which page
adapter ran first. Across 240 paired batches of 256 updates per target
on the same Wasm binaries, the median time per update fell from 6.699
to 5.581 µs on WasmGC and 6.020 to 4.825 µs on Linear. Median paired
reductions were 16.75% and 20.19%. V8 took 0.687 µs. This measures a
whole jsdom document. An element-only root lacks createTreeWalker on
both versions, and the old direct compiler imports TreeWalker functions
that the standard page adapter does not provide.

No IR, import or Wasm layout changed. The new walk agreed with the
original on 51,200 local comparisons across node moves, separate trees
and shadow roots. The 132 page tests passed, including reattachment
and nested shadow trees. Four legacy extern-class tests in
tests/dom-containment.test.ts also failed on unmodified 421c1e7466daf.
