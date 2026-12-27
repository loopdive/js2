---
id: 9875
title: "Use the QuickJS object tag for public linear JavaScript values"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: refactor
area: ir
goal: ir-full-coverage
related: [8381, 8647]
---

## Implementation Plan

Propagate an explicit JavaScript object role from the native declarations
through symbolic and physical type reservations. Keep the existing exact
validation of recursive declarations. One classification in
src/backend/linear/declared-types.ts supplies the public tag for initial
images, allocation, widening and dynamic tests. Leave internal records
and private type numbers in their own domains. Use the pinned wasm32
encoding from src/shared/contracts/quickjs-layout.ts. A payload address
belongs to the memory which allocated it. Exchange live objects across
heaps via owned handles, never by dereferencing another heap's address.

Check the pinned artifact and both the neutral and ordinary source paths.
Cover subtyping, identity, mixed objects and internal records, null,
observable property updates, and closed modules. Verify WasmGC output.
Keep a single classification without name matching or a second layout
for property storage.

## Result

An ordinary JavaScript object and its subtypes, functions, proxies,
promises and regular expressions carry the wasm32 JS_TAG_OBJECT (-1)
in a public JSValue. The low word is a pointer in the allocating memory.
The source program retains its property representation and identity.
This does not make an address portable across heaps or turn a record
into a QuickJS-owned JSObject. Internal records retain their reserved
tag. A type family that would change the object tag on widening is
rejected before emission. Private modules keep their own type numbers.

The pinned QuickJS 0.16.1 artifact read all 18 object cases before and
after O3. Null and string controls were distinct. The small comparison
with eight objects changed from eight module tags to eight object tags
with identical byte counts before and after O3. The Acorn 8.16.0
standalone and linear binaries each matched their respective base
byte for byte. Tests in tests/issue-9875-quickjs-object-values.test.ts
also cover identity, mixed records and subtype validation. Three
structural assertions for compact records fail on both revisions.
