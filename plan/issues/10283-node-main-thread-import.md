---
id: 10283
title: Load Node main-thread bindings and bound property reads during import analysis
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: testing
goal: npm-library-support
related: [10267, 10024]
loc-budget-allow:
  # Generated from the pinned Node tree. Regeneration is checked.
  - src/node-library/generated/node-files.ts
  # The read traversal owns the visited set. Count a receiver once per lookup, after its cycle check.
  - src/ir/analysis/object-flow/objects.ts
---

## Reproduction

The jsdom resource dispatcher loads Undici. Standalone Node can now load net but
throws on node:worker_threads. Undici reads markAsUncloneable and checks MessagePort.

## Scope

Link the pinned Node implementation for standalone Node imports. Expose MessagePort
when the guest reads it. Leave command and web resolution alone. This adds no host
thread service, channel implementation or structured-clone support for private flags.

A focused import exceeded 300 seconds. A CPU profile showed nested setters and error
hooks traversing many candidate receivers inside one built-in operation. The existing
call limit did not bound this work. Count receiver visits during bounded analysis,
abandon the entire attempt on exhaustion and retain the existing retry for unknown keys.
The compiler can continue without those proofs. Queries after analysis are unrestricted.

## Verification

- tests/issue-10283-node-worker-import.test.ts exercises both import spellings,
  global identity, main-thread state, primitive and object marking and the Wasm import list.
  The bounded version completed the first standalone run in 150 seconds on Node 25.9.0.
- tests/issue-10283-property-reads.test.ts checks exhaustion, retries, post-analysis
  queries and propagation of unrelated errors.
- The pinned Node generator check passed. The Lodash test still obtained a complete analysis.
- The two-file mock in tests/issue-10024-given-up-flows.test.ts saw one additional main.ts
  query on both the base e0babc200abbb2 and the candidate. Keep the expectation unchanged.
