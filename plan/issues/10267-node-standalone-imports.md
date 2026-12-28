---
id: 10267
title: Resolve the Node libraries used by the jsdom resource loader in standalone graphs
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
related: [10253, 10263]
loc-budget-allow:
  # Generated from the pinned Node source and instance-local bindings.
  - src/node-library/generated/node-files.ts
---

## Reproduction

Importing jsdom also loads Undici. Its utility, dispatcher, DNS interceptor and mock formatter modules
import net, http, dns, stream/web and console even for a document without remote resources.
The instance already has a TCP implementation and a resolver limited to local addresses.
The console used by internal warnings exports only error.

## Plan

Expose the embedded modules to standalone Node graphs. Keep existing web and command resolution.
Load Node's full console for public imports. Check the actual Wasm exports, module resolution,
and the absence of host network imports. Worker and messaging support is separate.

## Results

On e6813840efbbfb with this change, the standalone test calls isIP, reads HTTP status
and header data, exercises DNS argument validation, constructs a Console and releases
both stream locks. All six observations agree with Node. The import list allows only
clock and timer functions. The CommonJS and platform controls also pass.

The console now uses the pinned global implementation when explicitly requested.
Node without ICU has no process.versions.icu, so checking that property is safe.
Web Streams filter user frames from release errors. Our normal stack has only a header.
Skip the cross-realm filter only if its required frame prefix cannot occur. A supplied
stack with that prefix still requires the vm path. This change does not add a vm,
host network, worker or messaging service and does not establish a jsdom test pass.
