---
id: 10562
title: Avoid repeated work for computed own-property names
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

Inspect the generated own-property queries for ordinary objects and arrays.
Use the proof already available at the query in the IR or its lowering in
array-own-key-test.ts to avoid duplicate work. Reuse the common entry test
and the existing fallback. Do not duplicate the generic property operation
or introduce a second representation of property keys.

Check hit, absence, collisions, virtual properties, numeric indices and
key conversions against Node on both standalone targets. Compare native
loops with and without the change on arrays, ordinary objects and recursive
equality, reporting build and warm loop separately. Keep the proof local
and simplify the path it replaces.

The LLVM count before Clang on 4e14766443 shows the object table probe
already answers every array query. The extra work is finding the
predicate and its call method. Keep the table unchanged and specialize
direct method calls in src/ir/program/direct-method-calls.ts alongside
direct-string-calls.ts. Reuse the flow's built-in property proof and
check the actual IR reads and their uses. Only a closed, unmodified
chain can omit both reads. Keep the existing ownProperty algorithm for
the operands. Reuse the method scan for strings and property tests.

The long control still spends most of its per-iteration work inside the
table probe. Share the existing array-only-length proof between symbol
reads and own-name tests. The latter can answer an exact length identity
and a non-index name of different size. Keep the table for other names
and for receivers with additional entries. Check array subclasses,
indices, fresh equal strings, added and deleted properties and proxies.

## Verification

The source proof applies to the actual realm constructor and a pair of
single-purpose reads. Without object-flow facts, or in the presence of
possible writes, relinking, deletes, foreign realms or dynamic code, keep
normal dispatch. Both predicates share ownProperty with general calls.
The explicit receiver is detached so null and undefined still throw
after key conversion.

The symbol reader and name probe share hasOnlyArrayLength. The probe
rejects possible indices first and retains full comparison for same-size
nonidentical text. An instrumented LLVM control finds one probe per
array query both ways. The direct path drops one general read, a prototype
lookup and two builtin comparisons.

The ten scoped Vitest files passed all 216 tests with TZ=UTC and allocation
verification. The two prototype rows in issue 10031 also failed with
Europe/Berlin on unmodified 4e14766443 and passed in UTC on both versions.
Changing a built-in function's prototype remains an existing runtime
refusal, so that case checks the retained lookup in the generated code.
The native, Node and Bun drivers also passed 160 odd-count checks.

On macOS ARM64, 32 paired fresh processes with rotating order, 1,000
warm-up calls each, native without training against Node 24.24.0 and
Bun 1.5.0 build --compile. Ten million alternating array length and miss
queries took 128.399 ms before and 36.455 ms after, against 44.330 ms
for Node and 38.947 ms for Bun. The new build won 31/32 against each.
For ordinary names Node trailed JS2 at one million queries, while Bun
led. On fast-deep-equal 3.1.3 the two inputs improved about 8 percent
but remained behind both engines.
