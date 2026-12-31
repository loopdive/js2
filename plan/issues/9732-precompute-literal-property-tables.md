---
id: 9732
title: "Populate fresh ordinary objects with the known prefix of their data properties"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
language_feature: object-literals
goal: performance
related: [8530, 8871]
---

# Populate fresh ordinary objects with the known prefix of their data properties

A trace of the dynamic npm drivers on 2daf7ee29947 found eight new data
properties in Redux and thirty in Hono per operation. An experimental empty
bucket check still hashed every name and saved only about 2% in Redux.
Compile the known keys of an escaping object into their table positions.

## Implementation Plan

In src/backend/wasmgc/program, use the registered source operations for
ordinary literal creation and full data definition. Recognize an unobserved
straight-line prefix of distinct constant keys. Keep the prototype evaluation
and the value evaluations in order. Leave dynamic keys, duplicate definitions,
accessors and other operations on the normal path. Never expose a partly
constructed table to an initializer or move an effect across a branch.

Reuse knownPropertyTable, freshOrdinaryDataEntry and filledStorageFields for the
physical layout, including collision handling, attributes and enumeration
order. The internal carrier no longer needs the extern conversions of
knownDataEntry. Keep recognition separate from layout emission. Avoid duplicating
hashing or the representation of descriptor entries.

Check the emitted code and compare both targets to Node for collisions, key
order, effects, prototypes and redefinitions. Measure dynamic Redux and Hono
with the same inputs and checksums, and report size separately from time.

## Results

On 2026-12-26, two orders of 16 paired dynamic batches each on Node 25.9.0
arm64 against 6d9e5c8acb6c gave Redux 0.382 → 0.353 µs per operation
(−8.4% paired median, 32/32 wins) and Hono 1.909 → 1.878 µs (−0.8%,
20/32 wins, opposite signs between orders). Hono's speedup is inconclusive.
Standalone WasmGC O4 modules shrank by 12 and 60 bytes respectively.
The native medians were 0.105 and 0.451 µs. Redux createStore retains two
of six static data definitions, including the computed key.

All three new checks passed. Of 50 selected Test262 cases, both builds passed
the same 49, with the same unsupported function-valued prototype in the last.
The four failures in the comparable-carrier suite also reproduce on the base.
