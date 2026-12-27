---
id: 10057
title: "A bundle made for Node compiles without stand-ins: WritableStream, and Node's process by itself"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: runtime
goal: npm-library-support
sprint: current
related: [9351, 9353, 9816, 9899]
---

# #10057 — a bundle made for Node compiles without stand-ins

## Problem

`js2 bundle.js` refused a bundle of 1 MB that runs in Node (measured 2026-12-27 on main c81924d3a6):

1. `class Outgoing extends WritableStream`: js2 had `ReadableStream` but no `WritableStream`.
2. `module.exports = globalThis.process` and `process.nextTick(…)`: Node's `process` came only with `platform: "node"`,
   which the command has no option for.
3. `globalThis.Buffer = globalThis.Buffer || Own`: refused as a use of a missing global, although the program brings its own.

## Implementation Plan

- `src/stdlib/web/writable-streams.ts` (new): `WritableStream`, its default writer and its default controller after the
  Streams Standard §5. `src/stdlib/web/stream-queue.ts` (new): the queue with sizes and the strategy, taken out of
  `streams.ts`, so that the two kinds of stream share it.
- `src/ir-option/name-reads.ts`, `hasOwnAnswer`: the two uses in `globalThis.X = globalThis.X || Own` are no need of `X`.
- `src/ir-option/compile.ts`: a program without a page and a `platform` whose only needs are Node's globals (`areMetInNode`) is compiled
  as one made for Node. The mechanism of #9816 and #9899 does the rest.
- The names that tests used as examples of missing globals become Deno's and Bun's.

Quality: one queue for both kinds of stream; no second way to supply `process`; the check against Node that the tests of
#9351 had becomes a helper (`tests/helpers/answers-as-node.ts`).

Acceptance criteria: `tests/issue-10057-writable-streams.test.ts` answers as Node does, and
`tests/issue-10057-made-for-node.test.ts`; same bytes for the 805 programs and Acorn; the bundle compiles, starts and
answers a recorded session as in Node.

## Result

Measured 2026-12-27 on main c81924d3a6 plus this change, Node 24, 4 cores, one run each:

- The bundle with the plain command: 635 s, 8.3 GB at the peak, 16.6 MB with the default `-O3`; it starts in 0.4 s. Before: refused.
- A recorded session (18 echoes, 30 packets sent) with a small program that stands for the UDP socket: the same text and the
  same digest of every packet as Node, with one clock and one source of random numbers for both.
- Three places of the bundle still throw when they are reached (`assignment to "r" (f64) got dynamic` twice,
  `undefined-compare on f64`). The session does not reach them.

## Limits

- `process` as a value (not a member of it) brings all of Node's `process`: 2.7 MB in a program of three lines.
- With `ir: true` a program still gets `process` only from `platform: "node"`.
- No `pipeTo`, `pipeThrough` or `TransformStream`.
- A timer after `unref()` waits only while something else keeps the program running. js2 cannot see a socket that its
  host holds, so a program that serves one needs a timer that stays.
