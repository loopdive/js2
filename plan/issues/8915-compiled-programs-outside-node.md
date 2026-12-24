---
id: 8915
title: "Compiled programs outside Node: what works, what is missing, and a Cloudflare Worker example"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: docs
area: docs
language_feature: n/a
goal: platform
related: [639, 640, 642, 1099, 3337, 7172, 7419, 8916, 8917, 8918, 8919, 8920, 8921, 8922]
origin: "Project lead, 2026-12-24: try compiled programs on Wasmtime and edge platforms and write down what works and what is missing (#8915)"
---

# #8915 — Compiled programs outside Node: what works, what is missing, and a Cloudflare Worker example

## Problem

Nobody had checked where compiled programs run today. The README says Wasmtime
needs flags it no longer needs, `docs/standalone-io.md` documents a stdin
function that crashes, and there was no example for Workers (#642).

## Implementation Plan

1. Run 13 small programs, in both outputs, on every engine that can be installed
   from its official package, and 13 command programs on Wasmtime.
2. Write the result to `docs/running-outside-node.md`; correct the two documents.
3. `examples/cloudflare-worker`: a handler that works in workerd, with a test
   that runs the example's own files.
4. One issue file for each gap.

No compiler change here: other lanes own that code today.

## Result

- `docs/running-outside-node.md` holds the tables, the versions and the limits.
- The example answers requests in workerd and the same module answers on Wasmtime.
- New issues: #8916 to #8922. More evidence added to #3337, #7172 and #7419.
- Nothing was deployed: Cloudflare's and Fastly's own networks are not tested.
