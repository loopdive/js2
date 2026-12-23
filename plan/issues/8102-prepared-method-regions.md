---
id: 8102
title: "Share guarded prototype method checks across a Prepared cursor region"
status: done
completed: 2026-12-17
created: 2026-12-17
updated: 2026-12-17
priority: high
horizon: s
feasibility: hard
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7981, 8034, 8044]
assignee: "ttraenkler/codex"
---

# Share guarded prototype method checks across a Prepared cursor region

## Evidence

In eight rotated groups on 2026-12-17, two identical 05e33888 modules took
20.63 and 20.67 ms for the full warm Acorn 8.16.0 self-parse. The grouped
variant took 19.93 ms, direct Wasm 68.81 ms and native JS 3.82 ms on Node
25.9.0. Paired time fell 3.62% (bootstrap interval 0.38–4.66%). The O4 module
grew from 2,714,655 to 2,716,307 bytes. The separate integer entry experiment
had no clear additional benefit and is excluded.

## Implementation Plan

Use the existing receiver view in `receiver-layout.ts` and the private
allocation tags from `guarded-prototype-methods.ts`. Split literal provenance
and closed method checks into `receiver-helper-sites.ts` and
`cursor-method-tags.ts`. Let `method-region.ts` share adjacent checks and
`outlined-method-region.ts` lower the original continuation. Keep the
descriptor matcher and both own-read forms together in `own-layout-read.ts`.
Require an acyclic dependency between layout planning and its matchers,
a single emitted lookup prefix, and no new receiver keys from paired stores
in `bound-groups.ts`.

## Acceptance criteria

- Prove literal keys at closed helper call sites and preserve runtime checks
  for uncertain inputs. Require private closure tags for direct method targets.
- Reuse the receiver view and absence witness within an effect-free region.
  Check the current prototype and live method values. Retire the witness on
  structural writes. Outline the slow checks and preserve their rejection exits.
- Compare unmodified and forced-miss execution to native JS. Count warm hits
  and misses with shadowing, deletion, reinsertion and side-effecting getters.
- Check AST, API and token agreement, standalone imports, affected Test262
  verdicts and byte identity of the explicit JS-host controls.
