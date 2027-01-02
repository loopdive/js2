---
id: 11036
title: "An uncaught error in a callback stops every later callback of a program for Node"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: node-library
goal: npm-library-support
related: [11027]
sprint: Backlog
---

# #11036 — An uncaught error in a callback stops every later callback of a program for Node

## Problem

Programs for Node that are no command (platform `node`, target `standalone`), measured on main 2429e2ccc:

- After an error in a callback of `process.nextTick`, no later callback of `nextTick` runs. Node's loop over the queue was
  left by the error, its mark "a run is scheduled" stayed, and so nothing scheduled another one. Streams, zlib and the
  like wait for such callbacks. Most failing tests of ws came after one such error.
- After an error in a timer of `node:timers`, the timers due with it, and all later ones, never run.
- The host hears of neither, nor of a rejection that nobody handles: js2 is told not to report them, because a command
  reports them by itself, and in other programs nobody did.

## Implementation Plan

A command has the right rule already (`entry.js`): an uncaught error goes to one place, and the work that it left is taken
up again. That rule moves to `loader.js`, which every program has: `run`, `runThrough` and `call` are there once.

- `entry.js` only adds what a command has more: who takes an error (`takeError`), its queues, and its end.
- `task_queue.js`: the callbacks of a reaction run by `runThrough`. Without an entry, `takeError` gives the error to js2 as
  a rejection that only js2 hears of, so that the host gets it as it gets an error in js2's own timers. A rejection that
  nobody handles is looked at once no reaction is left, also where no timer or tick follows.

### Acceptance criteria

- Ticks and timers go on after an error, and a host that is asked about rejections hears of each error once, as in Node with a
  listener.
- Commands answer as before.

## Result

Both hold (`tests/issue-11036-errors-in-callbacks.test.ts`). ws's own tests, compiled for standalone WasmGC without the
optimizer on 2027-01-02: 204 of 206 pass, before 147.

## Still open

A listener of `uncaughtException` is only asked in a command. Two of ws's tests need one.
