---
id: 9327
title: "The realm tells the code around a program of rejections that nothing handles"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
goal: npm-library-support
parent: 9038
related: [8549, 9319]
---

# #9327: HostPromiseRejectionTracker

## Problem

Node ends a program when a promise is rejected and nothing handles it, and offers the event `unhandledRejection` first.
The Prepared realm had no HostPromiseRejectionTracker (§27.2.1.9), so js2 could not tell such a program from one that
finished. Every one of Node's own tests that uses a promise counts as "finished, but unverified" for that reason.

## Implementation Plan

- A private entry, `__js2wasm_track_rejections(watcher)`, next to the ones of the Test262 host's agents. Only the code
  that js2 puts around a program names it.
- `src/ir/program/dynamic-host-callbacks.ts` holds the functions that such code hands the realm: the agents' scheduler
  and this watcher. Both had the same call ("the element of a record, unless it is null"), which is now one helper.
- `settlePromise` reports a rejection without reactions, `reactTo` a reaction to a rejected promise. The realm has no
  [[PromiseIsHandled]], so the watcher hears of each such reaction. Node's bindings keep the set of reported promises
  and need the first only.
- The realm's records with a global of their own (the agent's waiters, the watcher) become one table in
  `native-realm-promises.ts`.

Acceptance: the order of the reports is the specification's; a program compiled whole that does not name the entry keeps its bytes;
one helper calls a function of the host, one writes an
element of a realm's record, one row builder answers such a record.

## Result

`tests/issue-9327-rejection-watcher.test.ts`: `then`, `catch`, `Promise.reject`, async functions, late handling, no
watcher, no promises. Unchanged bytes: the 805 programs of `scripts/prepared-byte-identity.mts` and 57 programs with
promises, async code and `Atomics.waitAsync`. A stored library serves programs it has not seen, so it carries the
reports always: 0.12 % more bytes for the runtime of an empty program, 0.03 % for a library with promises.
