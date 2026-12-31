---
id: 10310
title: "Forward Node HTTP headers through workerd and compare llhttp with native Node"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: platform
related: [9976, 10044, 10241]
---

# Forward Node HTTP headers through workerd and compare llhttp with native Node

## Implementation Plan

- Use the existing loopback benchmark and the same server in separate Node and
  workerd processes. Measure through the last response byte and validate every reply.
- Pass end-to-end headers through the WASI adapter, keeping framing under its
  control. Reuse the existing Node request and response objects and C callbacks.
- Check requests and responses against Node, including multiple cookies and
  requests on a reused instance. Remeasure with the same workloads.

## Result

The [workerd example](../../examples/workerd-node/README.md) now passes
end-to-end headers through the WASI bridge. The new route exercises
request IDs, separate cookies and bodyless 304 responses. Connection
fields, message framing and the per-instance counter stay with the host.
The guest still handles one HTTP/1.0 request per connection.

All five workerd modes matched the Node reference on the seven original
cases and three header exchanges each. The four focused suites passed
59 tests. Unmodified llhttp matched Clang for all 741 inputs.

The benchmark measured 5,400 requests each for the baseline and updated
example. The two parser variants traded places across rounds. Native
Node had the lowest median in every workload.
