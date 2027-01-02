---
id: 11052
title: "Node's events functions take the global AbortSignal and EventTarget"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: node-library
goal: npm-library-support
parent: 11027
related: [11035]
sprint: Backlog
---

# #11052 — Node's events functions take the global AbortSignal and EventTarget

## Problem

`getEventListeners(signal, "abort")`, `setMaxListeners(20, signal)` and `listenerCount` of `node:events` throw
`ERR_INVALID_ARG_TYPE` for every signal of a compiled program. The global classes are js2's own, and Node's library does
not know them. Five of the own tests of glob ([#11027](11027-npm-own-tests.md)) fail for this.

## Implementation Plan

Node has a protocol for targets that are not of its own class: `Symbol.for("nodejs.event_target")` on the constructor. So
the rule is that js2's own targets follow Node's protocol, and no function of Node's needs a case for them.

- `src/stdlib/web/events.ts`: `EventTarget` has that mark, and answers with its listeners under `Symbol.for("kEvents")`.
- `src/node-library/library-file.ts`: Node's own symbol `kEvents`, which is in no protocol, becomes that one.
- To take Node's classes in place of js2's, as [#11035](https://github.com/loopdive/js2/pull/10806) does for `URL`, would
  give `fetch` and `setTimeout` of `timers/promises` signals of two kinds.

### Acceptance criteria

- The functions answer as in Node 24 for a signal and a target, and still throw for another object.
- `events.ts` does not grow by more than it loses.

## Result

Test: `tests/issue-11052-node-events-of-global-targets.test.ts`.

Still open: `getMaxListeners(target)` throws until `setMaxListeners` was called for the target, where Node answers the
default.
