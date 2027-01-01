---
id: 10825
title: Locate a built-in function by its immutable metadata index
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: high
task_type: performance
area: codegen
goal: performance
related: [7354, 8002]
assignee: ttraenkler/codex-astra-ordinal
---

## Implementation Plan

A large realm searches several singleton globals for each function it recognizes.
Measure an indexed lookup when the metadata ids are the catalog positions.
Keep the identity check against the current realm and retain the existing search
for shared or sparse ids.

- Reserve the private index in native-builtin-functions.ts. Include it in the
  realm's saved globals.
- Build the index after singleton allocation and use it in builtin-function-bodies.ts.
- Check clones, foreign functions, source closures and missing ids. Exercise both
  garbage collectors and compare the results of complete programs with and without
  the change. Check code size and repeated execution before keeping it.

## Design and acceptance

Keep the choice beside the existing resource reservations and keep the
identity check in the neutral function matcher. Share the metadata layout
selection with the source closure test, the reservation of named functions
and the reference types used by the call signatures. Keep the bucket lookup
as the fallback. Reuse its identity comparison for frequent receivers before
indexing. Report emitted sizes separately from the source budget. Require
the built-ins layer to stay within the existing code line budget of
check-loc-budget and check identities in multiple realms.

## Implementation

Use the index only for consecutive metadata ordinals in catalog order, with
65 through 1,024 entries. The old search has at most 64 buckets. The upper
bound limits the extra references and the operand stack of the fixed array
initializer. Publish the realm-local vector after all its functions exist.
Check the real singleton even when the ordinal is in bounds. Compare the
frequent borrowed-call receivers directly before reading the metadata.

The source-closure test and the matcher now share the layout walk. Function
reservations share the signature types and the naming of roles. The built-ins
layer uses seven fewer code lines by the repository's accounting.

## Verification

The 183 tests in 16 files include the second-realm suite, both table ends,
a clone, negative and out-of-range ids, and a separate instance. In a copy
with the intervening main changes, 58 tests in five files passed. Three stale
expectations reproduced on the unchanged base. Constructor tests now check
the actual inherited value and the two instance relationships. A shared
dispatch arm is followed to its callers for the layout exclusion test.

In paired runs of complete applications, each fresh process executed both
calls and had to return the same answer on both. The most lookup-intensive
validation program took 646.5 ms instead of 683 ms on the second call in
the native build, 765.5 instead of 794.5 ms in linear memory and 1,385.5
instead of 1,399 ms with managed references. The linear module grew by
6,559 bytes. The other two outputs shrank by 15,792 and 5,870 bytes.

The three controls do not show a uniform speedup. The native medians
went from 163 to 160 ms for parsing, 535 to 532.5 ms for rendering and
502 to 502 ms for collection operations. With managed references the
parser took 308 instead of 307.5 ms. The two additional identity checks
can cost time on misses.
