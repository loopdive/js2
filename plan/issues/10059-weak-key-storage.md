---
id: 10059
title: "Keep entries of permanent weak collections with their object keys"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: hard
task_type: performance
area: ir
goal: npm-library-support
horizon: s
sprint: current
related: [1242, 7933, 8385, 9059, 10041]
---

# Lifetime of weak entries

In standalone WasmGC, a module can hold an empty WeakMap for as long as it runs. The realm's ordered
storage keeps a strong reference to each new key and its value. ESLint's private state for each new
Linter includes its source and configuration. Even when the caller keeps only the diagnostic count,
the map keeps the entire graph.

## Implementation Plan

- Prove that a module holds a particular weak collection for the rest of its life. Use the evaluated
  startup heap, the globals a loader restores and the remaining code. Disqualify exports, any possible
  later write and collections that already have entries. Keep the existing representation when the
  proof or a supported key holder is absent.
- Give each admitted collection an internal identity. Link a private entry to its key without storing
  a reference from the collection to the key. Respect key identity, including distinct proxies. A
  frozen object still works as a key. The entry must remain invisible to reflection and private names.
- Preserve weak key validation, aliases, stored null and undefined, overwrites, deletion and reinsertion.
  Read after callback effects where an operation can reenter. Ordinary Maps and Sets keep their ordered
  storage. A short-lived map with a long-lived key must still release its value when the map dies.
- Cover root proof and refusal with deterministic tests. Compare observed JavaScript results, validate
  generated modules, and measure retained memory in a separate experiment without GC timing in CI.

## Scope and proof

The WasmGC loader examines the original globals and every remaining function body after startup.
One direct alias that cannot be replaced is sufficient. A global export or a nested global.set rules
out that alias. The loader installs the token only after restoring the graph, at the relocated index.
The native collection size slot identifies the carrier. Its size must be zero and its brand must be
WeakMap or WeakSet. This avoids migrating entries created during startup or splitting their state.

A private node on the collection supplies an empty field record as its unforgeable identity. That
record holds no reference back to the collection. A matching private node on an object key holds a
one-key collection, keeping the existing lookup, overwrite, reentrant upsert and deletion algorithms.
Deletion drops the value. The empty store can remain with a live key for reuse. Freezing, proxy
identity and class fields keep their JavaScript behavior. No property or host import is required.

This is a partial improvement to retention. Symbols and values with no ordinary holder, including
some closed object literals, still use the strong vectors. A collection created after startup, a
collection with preexisting entries and the Linear backend receive no token. The private-field
probes and a store per admitted key and collection cost time and allocation. No throughput gain
is assumed.

## Evidence

- In the existing ESLint 10.0.3 universal benchmark, the native standalone weak collection holding
  linter state had exactly 291 entries after 291 documents. A terminal diagnostic clear followed by
  GC released 51,560,648 bytes. The released keys included the first abandoned Linter.
- A separate instrumented prototype on that binary reduced heap growth over 552 warmed documents
  from 103,999,536 to 6,146,288 bytes when marking the observed permanent map. The prototype was
  manually marked. This comparison does not measure a rebuilt ESLint with this compiler.
- On Node 25.9.0 the compiler candidate produced an import-free 29,302-byte WasmGC module for an
  empty top-level WeakMap. Each iteration adds a fresh Object.create(null) key and a value that
  refers back to the key. After 4,000 warm keys, heap growth for another 16,000 keys was 1,016
  bytes. Replacing just the 48-byte loader marker by Wasm nops on the same module measured
  3,924,984 bytes. Both runs returned 2,001,000 for each of ten 2,000-key batches. A closed
  literal control retained about 154 bytes per key either way. These are local GC observations.
- The focused test checks the permanent-alias proof and three markers in the actual loader, then
  exercises the module five times. A separate Linear run matched all eleven groups in each call.

## Layout boundary

The builtin methods for all four collection types are considered together. For example, a set
call on a normal Map can have a WeakMap arm even in a source that never reaches WeakMap.
The first version therefore added a private list to a plain Map program. The existing #8482
optional-fields check caught this. The object survey now records whether a resolved or global
constructor is weak. Only such realms request private storage for a weak arm. This demand
fact cannot establish that an individual collection survives for the life of the module.

The source survey checks constructor names using a shared predicate. The whole runtime
includes the capability because its inputs are unknown. The family reservation and iteration logic
is unchanged. The only module-records.ts addition is optional metadata in FieldDef.

## Final verification

26 selected tests passed on the final revision. The focused run included the ordinary Map layout control and separate WasmGC and Linear cases. The other cases in the filtered suites were outside the run.

The full focused 8482 collection suite, 10059 and 8635 append checks passed all 42 cases after the whole-runtime type check identified a missing demand flag.
