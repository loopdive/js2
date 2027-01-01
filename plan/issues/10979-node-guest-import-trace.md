---
id: 10979
title: "Trace dynamic imports from registered CommonJS and ES guest files"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10976, 10962, 10637]
---

# Import diagnostics from guest files on WASI

## Implementation Plan

- Compare native Node v24.24.0 and both WASI images of 877014ea4739
  using copies of registered CommonJS and ES files. Observe success,
  a cached import, a builtin and a rejected relative lookup. Require
  17 events, preserved error and result identity and the two copied
  caller URLs. Check a throwing getter before tracing and unsubscribe
  before the last request.
- In scripts/node/lib/runtime/guest-esm.js keep conversion and option
  access before the trace. Factor out the existing async job loading
  so both cases still use the same job map and evaluation.
- Share the module.import channel wrapper with node-import-helpers.ts
  and use the cache registry to pass it to the guest loader. Programs
  without diagnostics_channel should never load it for tracing.
- Register finite builtin choices from guest templates and route a
  CommonJS entry's builtin imports through the same guest job map.
  Check namespace identity across the two loaders and four additional
  events with the entry URL.
- Reuse the evaluation visitor for guest import edits. Regenerate
  commonjs.ts from the pinned Node tree. Verify the shipped runtime
  against its source, exercise the registered loader with and without
  tracing and run the existing linked import tests.

## Results

At 877014ea4739 the copied CommonJS caller loaded its child twice and
the copied ES child loaded node:path and caught a failed relative
import. Both WASI images emitted 0 of 17 events. The same program
observed all 17 after the change, matching Node v24.24.0.

A second probe added a computed choice between path and node:path
and a dynamic import from the original CommonJS entry. Both images
previously stopped with an unsupported node:path builtin. Now all
three executions agree on 21 events, including the entry's four, and
one namespace across the three files. Both WASI exit codes match the
native success marker of 23. The compiler emits its existing synthetic
default export warning for the CommonJS command.

Both new regression tests and the nine tests from #10620, #10637
and #10976 passed. The source check also confirms that a project
without diagnostics imports has one path loader and no trace wrapper.
The pinned library rebuild and --check, type checking and lint passed.
The comparison covers registered sources and finite requests. It
does not measure the full Node test corpus or general runtime loading.
