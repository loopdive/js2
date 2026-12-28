---
id: 10241
title: "Compile unmodified llhttp for Node on workerd with C jumps, callbacks and struct results"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: medium
horizon: l
feasibility: hard
task_type: feature
area: ir
language_feature: c
goal: platform
sprint: current
related: [9535, 10044]
---

# Compile unmodified llhttp for Node on workerd

## Implementation Plan

- Resolve function-scoped labels in the C frontend and express unstructured
  jumps with the existing structured loop and switch IR. Keep ordinary C
  functions on the existing path.
- Use caller-owned storage for aggregate results. Lower direct and indirect
  calls with a single calling convention. Generate dispatch only for the
  signatures actually used and functions whose addresses are taken.
- Reuse the C translation units and the addressed-module export path. Build
  Node's pinned llhttp sources as separate unchanged units. Wire a fixed set
  of real C callbacks to the existing Node HTTP binding on workerd.
- Exercise the features independently and together, compare with Clang,
  and verify HTTP responses and streaming with the same server under Node.
  No rewriting C input or parser-specific code in the compiler.

## Result

The [workerd example](../../examples/workerd-node/README.md) compiles
the three Node C translation units unchanged and exports the parser entry
points from a reactor. Its build checks the pin and optionally compares
741 input segmentations with Clang. All matched, including 344 malformed or
incomplete inputs. The local workerd comparison matched Node on seven cases
per mode, plus concurrent requests, streaming and the WASI upload limit.

`tests/issue-10241-c-llhttp.test.ts` checks the language features separately
and together. `tests/dogfood/workerd-node-test.mjs --llhttp` exercises the
real integration. The binding is limited to this demo's strict requests.
The C compiler has no dependencies on the parser or worker.
