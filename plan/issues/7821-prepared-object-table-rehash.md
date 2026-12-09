---
id: 7821
title: "Reuse live descriptors when growing Prepared ordinary property tables"
status: done
sprint: current
created: 2026-12-05
updated: 2026-12-09
completed: 2026-12-09
priority: high
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir, runtime
goal: ir-full-coverage
related: [1837, 3518]
---

# Reuse live descriptors when growing Prepared ordinary property tables

The Prepared WasmGC grow operation invokes general insertion for every live property.
Insertion creates a replacement descriptor. For an accessor, growth subsequently looks up
that replacement to copy its getter and setter. Growth already has the original entry and
a fresh table containing no duplicate keys or tombstones.

## Implementation Plan

In `src/runtime/wasmgc/values/ordinary-object-storage-bodies.ts`, share the existing scan
of a live property table between the direct and Prepared definitions. In
`ordinary-object-storage-definitions.ts`, implement Prepared relocation: hash each live key,
probe for a free slot, then store the original descriptor reference. In
`src/backend/wasmgc/resources/native-object-storage.ts`, reuse the issued lookup hash.
The Prepared grow body should contain one hash call site and no insertion, lookup or
descriptor-allocation site. The direct grow body must emit its original instruction sequence. Keep insertion, lookup
and relocation on one wrapped-probe instruction builder in `object-key-bodies.ts`
(`startObjectPropertyProbe` and `advanceObjectPropertyProbe`).

Publish the fresh table after relocation. Preserve live count, insertion sequence, property
attributes and both accessor closures. Numeric hints on interned keys may point at a
different live entry after growth. Lookup must check that entry against the key.
Verify collisions, symbols, deletions, non-extensible receivers, stale hints, data updates
and accessors through executable Wasm. Compare original and candidate JavaScript environment
and direct-backend artifacts byte for byte.

## Validation

- Public main `5d30ff277542` (2026-12-05): 49 storage, lookup and numeric-hash tests
  passed on the candidate. A physical control relocates five properties on an internally
  grown non-extensible receiver. Main loses all five and the candidate retains all five.
  Both builds reject an attempt to define a sixth property through the ordinary descriptor
  API before growth. The source-level `Object.preventExtensions` intrinsic is unsupported
  at this revision.
- Across 64 deterministic mixed string/Symbol sequences (8,192 operations), the original
  and candidate produced identical property counts, sequence numbers and slot contents
  across 635 table snapshots (56,608 slots).
- Three source programs ran in required Prepared Standalone mode. Cached reads through
  growth and deletion, an accessor with its receiver, and reinsertion all matched the JS
  oracle. Each wrong-value control threw. Twelve public-entry artifacts across the JS
  host, forced direct JS host and forced direct Standalone probes matched in binary,
  Wasm text, imports, declarations and generated helpers. Each returned its expected value.
- Public main currently rejects the pinned Acorn corpus at `new RegExp`. For the full
  corpus and speed measurements use the separately verified Acorn integration
  `7ee1d63d6850`; distinguish source-built modules from WAT experiments.
- On that integration, the raw source-built module matched all 23 reference ASTs with
  zero imports and zero abort bodies. The independently replayed O4 module matched all
  23 again. Only the body of `__ordinary_object_grow` changes: 221 to 179 bytes raw
  (one of 1,405 functions), 188 to 166 bytes at O4 (one of 858). The O4 module shrinks
  from 2,868,089 to 2,868,067 bytes.
- O4 control SHA-256 `e3665fd9072143b925b1a9600eeb4682a0b05f01b94953ab454223f30f20026e`;
  source-built candidate `2f324d8b8eb55458ce18d631da058e3965449c432dfb709d0fe594842f5283e1`.
- Three instances in one Node 25.9.0 process, six fresh processes per corpus input,
  30 warmups then 72 measured parses per arm per process. Self-parse time fell 1.72%
  (paired 95% bootstrap interval 0.56–2.24%). Parsing `real/edge.js` while keeping the
  ASTs took 2.70% longer (1.62–3.98%). Against the second identical baseline the effects
  were 1.56% faster and 2.64% slower respectively. These measurements exclude startup,
  compilation and initialization.
- In the process-isolated control (one process per arm, six groups, 20 warmups and
  30 measured parses per arm per group), the paired reduction was 0.15% on self-parse
  (95% interval −1.89 to +3.59%) and 1.65% on retained Edge (−3.57 to +20.33%).
  The two identical baseline processes on Edge differed by 2.90% (−7.91 to +8.80%).
  A workload-independent speedup remains unproven.
