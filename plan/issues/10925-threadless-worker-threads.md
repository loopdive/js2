---
id: 10925
title: "node:worker_threads in a program for Node that is no command"
status: done
completed: 2027-01-01
assignee: ttraenkler/node-thread
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: easy
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10123, 10432, 10867]
layer-budget-allow-built-ins:
  count: 120
  reason: "2027-01-01: the members of node:worker_threads for programs with one thread; the channels and the clone are those of the web library."
---

# node:worker_threads in a program for Node that is no command

jsdom 30 and undici 8.9 load `node:worker_threads` at their start, as many packages do, for `markAsUncloneable`, its
channels and `isMainThread`. js2 had the module only for WASI commands, whose host starts threads. Any other program
ended with `Cannot find module 'node:worker_threads'`.

## Implementation Plan

With `platform: "node"`, a program without a command host gets the module too, with one thread alone.

| Place | What |
| --- | --- |
| `src/stdlib/worker-threads/threadless.ts` | The module, a part of the web library: it shares the ports of issue 10867 and the clone. |
| `src/compiler/worker-programs.ts` | What puts a global in place of the imports now takes which one, and serves both modules. |
| `src/stdlib/web/cloneable.ts` | `KEPT`: the objects that `markAsUncloneable` and `markAsUntransferable` name. |
| `src/resolve/cjs-command.ts` | The module needs no file in a program for Node either. |

`new Worker(…)` throws and says why. Acceptance: the members answer as in Node 24 and 25, and commands stay as they are.

## Result

`tests/issue-10925-threadless-worker-threads.test.ts`. Left out: `BroadcastChannel`, `locks`, `moveMessagePortToContext`
and `postMessageToThread`. A command gets the new members once PR 10305, which rebuilds its module, is on main.

Issue 10867 had changed the text of `AbortController` without `npm run build:library-facts`, so programs with it lost
the proof that js2's library leaves their built-ins alone, and with it known types. The list is current again.
