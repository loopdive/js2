---
id: 7735
title: "Reuse the cached string hash after a failed own-property slot hint"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-03
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
goal: ir-full-coverage
related: [3673, 7354]
---

# Reuse the cached string hash after a failed own-property slot hint

## Measured problem on the local Session B stack

On the frozen #7733 Acorn 8.16.0 O4 self-parse, ordinary own lookup ran
5,483,743 times per warm parse. The slot hint answered 2,957,911 calls.
Of the 2,525,832 remaining calls, 2,492,438 already had a cached hash.
Of those remaining calls, 2,501,089 terminated with an absent property.
Two successive warm parses agreed on all counts and returned 422 statements.

## Implementation Plan

After a failed live-slot check for a hashed string, reuse its cached hash
to select the initial bucket. An uncomputed hash falls through to the
canonical hashing function, as do symbols and other string representations.
The existing power-of-two table mask removes the high cache-valid bit.
Lookup still checks the current entry, tombstones and key equality.

In a post-O4 prototype on the same input, warm medians over 31 alternated
pairs per order were 265.06 to 259.88 ms and 298.44 to 280.21 ms.
The prototype won 45/62 pairs. These are measurements of reassembled
modules; one assembler job overlapped part of the prototype experiment.
The measurements below use the actual compiler output.

## Production measurements on the local Session B stack

The local Session B stack used the frozen #7733 compiler as the control.
Acorn 8.16.0 parsed its pinned 230,975-byte ESM source. The raw comparison
changed only `__ordinary_object_findOwn` among 1,052 function bodies.
Counting calls on two successive warm parses after O4 showed 324,631
hash helper calls per parse, down from 2,817,069. All four standalone
artifacts in the timing comparison had zero imports.

On Apple M4 with Node 25.9.0, warm parser medians in opposite starting
orders were 228.88 to 224.01 ms and 226.60 to 220.57 ms. The candidate
won 57 of 62 pairs. Native V8 took 4.12 / 4.07 ms and the old direct
compiler's output took 73.39 / 71.73 ms. Five warmup calls followed the
first checked call per lane. One Test262 worker ran concurrently. These timings apply to the local Session B stack on 2026-12-03.
The candidate took 381.18 s to compile and 77.82 s in Binaryen. Reading,
loading and initializing the candidate module took 54.71 ms in each
rotation. Its first parse took 913.60 / 1,018.31 ms.

The predecessor and candidate had identical verdicts and diagnostics
on 30 original Test262 files. Both passed 27, refused two Symbol inputs
and reached the same existing JSON-formatting failure in the historical
edition -2 case. All 55 emitted code sections changed by 19 bytes.
Eight fixtures produced byte-identical output in each of default JS-host,
forced-direct JS-host and forced-direct Standalone. Diagnostic controls
covered uncached and zero hashes, stale slot hints, rope equality, Symbol
collisions, deletion and table growth. These are targeted local results.

## Isolated main integration on 2026-12-03

Upstream base `658d7dbd74d8` already cached the FNV hash in the canonical
hash helper. Its ordinary own lookup called that helper after classifying
the key. The port proceeds in two measured build phases. First, the
Prepared ordinary lookup owner opts into a slot hint and deferred key
classification. A hint retrieves an entry from the current receiver table
and verifies the live entry and exact key. The second phase reuses the
cached hash on the guarded miss. The mixed owner and the direct backend
keep the existing lookup body, including their legacy string-cache uses.

On Node 25.9.0, the four focused suites passed 148 tests on the combined
port. They exercised Wasm lookup after a slot moved across colliding
receivers and after deletion, plus Symbol identity and equality across
flat strings, slices and ropes. The adjacent mixed-owner suite had the
same 13 fixture failures and 24 skipped cases on pristine upstream and
the combined port. The fixture fails before lookup, while resolving the
missing `toLocaleString` native literal. The stale body-mutation assertion
reproduced on upstream. The updated assertion verifies the exact function
name reported by the reservation ledger at seal.

At each phase, eight fixtures emitted bytes identical to upstream in each
of default JS-host, forced-direct JS-host and forced-direct Standalone.
The comparison checked receipt evidence that the two forced modes entered
the direct compiler. The two phase comparisons matched all 48 pairs.
An import-free Prepared Wasm witness read the same property keys across
different objects and performed a deletion. Static and computed reads
returned the same values in all phases. The three raw products were
42,109, 42,239 and 42,258 bytes. Only `__ordinary_object_findOwn` changed
among 95 function bodies in each phase. TypeScript, Biome, Prettier,
and the LOC and function budget checks passed.

The three-phase Test262 comparison used 30 original files from
`b363f29d3c43` in required Prepared Standalone mode. The selection contained
14 ES5, four ES2015, one ES2016, two ES2020 and nine unclassified files.
Every phase passed 15 files in both strictness modes and produced the same
ten compile refusals and five runtime failures. Verdicts, diagnostics,
abort lists, verified-route flags and harness source digests matched per
file. The slot phase grew the 20 emitted products by 130–134 bytes. The
cached-hash phase added 19 bytes to each. The exact manifest SHA-256 was
`d2598e34f3990f2f704a1ab511fc181771f65f0897be5ccff132b13b448b00b1`.

## Current-upstream publication

At `31c2f92e5ec7` the four source and test paths were still identical to
the isolated integration base. This publication reuses that validated
patch unchanged. The four focused suites passed 159 tests, and all 24
JS-host/direct byte controls matched current upstream. The import-free
Prepared smoke module returned the same results for static and computed
reads across colliding receivers and after deletion. Its only changed
Wasm body was the ordinary own lookup, which grew from 157 to 306 bytes
among 95 function bodies. The total artifact grew from 42,144 to 42,293
bytes. Current-upstream validation is separate from the Acorn timings
and the earlier three-phase Test262 comparison.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7788 (`bdbb729864`, 2026-12-04).
