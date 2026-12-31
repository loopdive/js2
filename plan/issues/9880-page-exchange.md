---
id: 9880
title: "Avoid a second proxy lookup when calling a page method"
status: done
updated: 2026-12-27
completed: 2026-12-27
created: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir, runtime
language_feature: dom
goal: npm-library-support
related: [9449, 9817, 9825, 9846, 9851]
---

# Avoid a second proxy lookup when calling a page method

In the Lit 3.3.3 full document benchmark on b531bc09c6ceb, one warm
update calls setAttribute, reads nextSibling and writes data. The
15 numeric crossings include three requests, two single-word answers
and one two-word answer. Each request and each reply allocates a new
array on the page side. A first run took 4.83 µs per update on WasmGC
and 4.24 on Linear, compared to 0.64 on V8.

## Implementation Plan

Measure request storage and reply storage separately in pageExchange
and replyWriter in src/runtime/page-line.ts. Keep the existing decoder,
operation tags, text acknowledgement, synchronous side effects, errors
and call writeback. No new import or cached DOM permission. A decoded
request must remain intact while its handler calls back into the program.
A new start must discard interrupted input. A short answer after a long
one must have no stale tail.

Prefer one encoder with shared storage and no duplicated type dispatch.
Compare the same O4 modules and the same page in rotated paired runs,
including native V8. Check the real DOM changes, checksum, identity,
nested calls and all numbers on the wire. Measure the combined effect
with the other page changes. Keep only changes with evidence of a benefit.

## Selection after measuring buffer reuse

The pooled numeric buffers took 1.012 and 1.006 times the original
time on WasmGC and Linear across 240 paired batches per target. Even
the best isolated buffer change was within 0.3% of the original.
Do not ship those changes. The host cannot recover time spent in the
compiled page library. Measure that part with the same wire traffic.

The generated run function in src/ir-option/page-library.ts gets the
identity of a page receiver through the same proxy as arbitrary user
accesses. In byAnyName the constructor defines this as an immutable
own data property. Try resolving it directly on the target, then try
using the existing stable correspondence between page objects and
their numbers to avoid the proxy round trip. Keep normal property
lookup for unknown receivers, including external proxies and derived
objects. Keep byWrittenName and all permissions unchanged. Test method
rebinding, accessor effects, nested calls and wire equivalence. Use the
existing id table. Do not retain a second index of every element.

## Design for the generated library

In OBJECTS.byAnyName, compare a reverse table per proxy with a single
last target checked against the existing objects table. The latter must
reject a different this even on the first lookup, during nested argument
evaluation and when using Reflect.get. Avoid inherited entries in the
private table. A hit can bypass the internal identity read only, never
a page operation. Compare many distinct elements as well as a hot node.

Quality criterion: fold the second method lookup and separate methods
table into written. Leave properties false. Give each known method
one shared strict function when the table is initialized. Keep the
receiver proof local to method dispatch. Other reads still use the
ordinary traps.

## Implementation and review

The get trap remembers the last target that supplied a method. The
function checks that the current receiver is the exact proxy for the
target's immutable id. An intervening call can overwrite the hint.
In that case a miss simply reads the actual receiver as before. An
outer proxy, a different receiver supplied through Reflect.get, and
an extracted method rebound with call all keep their effects. The
host still checks reachability on every request.

The first version created methods on demand. Independent review
identified two failures that I reproduced on WasmGC. A page object's
Symbol.toStringTag getter reentered while checking whether the object
was a store. This created a second function for the same method.
Also, a configurable attribute on Object.prototype reached the id
descriptor. Creating the functions at startup closes the reentry
window, including a pass-through Map.get override. Capture defineProperty
at startup and use a descriptor without a prototype. Give the two
private arrays no prototype to keep inherited indexed accessors out.
The reviewer approved the revised code and tests.

For the first receiver experiments I exercised 16 through 8,192
distinct elements. A reverse Map would retain a second entry per
proxy. The selected design retains only one extra reference. Binding
the Map methods up front slowed the Lit driver by 3.0% and 4.0%.
A dictionary variant was also competitive, but overlapped the
concurrent React work in isKept. The final change leaves that
predicate unchanged. Three-way file merges with the React branch
at 1b599dd851c5a and compact requests at 5bbe4a5ba314 were clean.

## Measurement on 2026-12-27

Use Node 25.9.0, lit-html 3.3.3, jsdom and the O4 Prepared compiler.
Run `node --import tsx benchmarks/lit-render.mjs` with and without
`--element`. For paired measurements, use the same driver with named
binaries from main 19559ff71f13a and this change, each also built with
the compact requests and proxy invariant changes (5bbe4a5ba314 and
fcdbf2dd147b7). The three source files in those changes match main
before applying their respective patches. Rotate native and Wasm runs,
reverse the variant order in alternate processes, and measure 60 batches
of 256 updates after 30 warmup batches in each of four processes.
The driver checks the checksum, markup, node identity and the 512 DOM
mutations of a separate batch. For the embedded case it checks the
unrelated sibling as well. Focused tests ran concurrently with this
comparison. Percentage changes use medians of paired ratios.

Instrumented copies on both backends produced identical numbers in
all 3,840 request and response pairs per variant. Per update on main,
proxy checks dropped from 229 to 213, descriptor lookups from five to
four and dynamic data definitions from eight to four. With the two
other changes, proxy checks fell from 213 to 198 and descriptor lookups
remained at three. The 15 boundary calls per update are unchanged.
Direct Wasm compiled in 2.408 s but could not link the required
TreeWalker_set_currentNode and TreeWalker_nextNode imports with page@1.

### Warm µs per update

| Root | Other changes | Native V8 | WasmGC before → after | Paired saving | Linear before → after | Paired saving |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Document | none | 0.696 | 4.798 → 4.493 | 6.39% | 4.108 → 3.831 | 5.97% |
| Element | none | 0.847 | 5.411 → 5.107 | 5.43% | 4.678 → 4.448 | 4.88% |
| Document | both | 0.696 | 4.188 → 4.121 | 2.69% | 3.531 → 3.400 | 3.90% |
| Element | both | 0.847 | 4.884 → 4.698 | 3.82% | 4.147 → 4.013 | 2.71% |

On main the four process medians improved in all four cases. With both
other changes, one process was 2.17% slower for WasmGC on a document.
The fastest combined result reached 0.206× V8 on a document and 0.210×
on an element, both Linear. This measures a warm Lit template update in
jsdom, not browser layout, an entire page or the npm directive driver.

### Setup on a full document

| Build | Named bytes | Compile s | Optimize s | Module ms | Init ms | First render ms | Empty batch µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC before | 992769 | 7.92 | 2.07 | 2.53 | 16.66 | 17.45 | 0.85 |
| WasmGC after | 995872 | 7.97 | 2.30 | 2.71 | 24.86 | 13.22 | 0.91 |
| Linear before | 1204639 | 7.78 | 2.32 | 1.22 | 11.42 | 13.23 | 1.15 |
| Linear after | 1206884 | 8.01 | 3.15 | 1.18 | 14.49 | 8.46 | 1.02 |

One compile per build. Module measures repeated WebAssembly.Module
construction. Native import took 4.17 ms, first render 3.17 ms and
empty batch 0.75 µs. The startup tradeoff is visible. Initializing
the method table takes more work, while first render becomes cheaper.
The medians of the sums of module, init and first render were 40.57 →
42.04 ms on WasmGC and 26.13 → 24.05 ms on Linear. Startup samples
vary substantially. The named modules grow by 3,103 and 2,245 bytes.

A separate four-process check generated each method call directly in
the array literal. It did not consistently lower initialization time
(22.19 → 22.74 ms on WasmGC, 15.87 → 14.83 on Linear). The single
mapping step avoids generating a call site for each method name.

### Remaining costs

Three separate CPU profiles per combined module, after 120 warmup
batches, covered 520 batches of 256 document updates each. Of 9,904
WasmGC and 8,978 Linear samples the Wasm portion was 63.8% and 58.1%.
The host exchange accounted for 34.6% and 40.2%, including jsdom.
The program still spends time on property retrieval in Lit itself.
The exclusive shares of js.object.get, lookup and ordinary object
findOwn sum to 15.1% and 16.9% of all samples. These are sample
shares, not estimates of achievable savings.

### Validation

The nine focused suites for page operations, globals, numeric transport,
dynamic names, custom elements, boundaries, returned nodes, tree walkers
and receiver identity passed 169 of 169 tests. A temporary Node resolver
decoded the space in the local volume path for the existing compile-apart
worker. TypeScript, Biome and Prettier passed. No test262 execution
result is claimed for this page-only change.
