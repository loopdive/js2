---
id: 10993
title: "Enable Node's iterable streams for programs that request them"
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
related: [10373, 8549]
---

# Iterable stream modules

## Implementation Plan

- Compare v24.24.0 with and without --experimental-stream-iter. Record
  missing modules and unsupported arguments across the pinned corpus before
  and after the change. A previous scan reported 163 files with this flag.
- Use the existing startup option parser and the guest's option values for
  stream/iter and zlib/iter. Align graph resolution and public module names
  with native Node. Reuse Node's original sources and regenerate bindings.
- Exercise aliases, option ordering, package shadowing and disabled launches
  in regression tests. Run a sample of the original tests through WasmGC.
  Keep unresolved imports and runtime failures visible.

## Results

Regression coverage lives in `tests/issue-10373-node-startup-options.test.ts`
under the iterable stream modules suite.

- Compared all 4,724 in-scope graphs at 51888110a2c3 against the same
  checkout with this change. Only the 163 requesting the switch changed.
  The same ten analysis exceptions remain. 46 graphs have no missing
  mandatory module or unverified reason. Dynamic imports remain unverified.
- All 13 startup tests passed. The generated library check and typecheck
  passed. The compiled probe agreed with Node on both module identities,
  resolved names, exported functions and the output of textSync.
- Ran eight original v24.24.0 test-stream-iter files on both engines.
  from-sync, pull-sync, namespace, broadcast-basic, consumers-text and
  consumers-bytes passed on both. transform-sync and transform-roundtrip
  passed on native Node and failed in WasmGC at the missing BrotliDecoder
  of the zlib binding. No compiler refusals or skips.
