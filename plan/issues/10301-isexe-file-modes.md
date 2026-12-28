---
id: 10301
title: Preserve guest file permissions for the isexe compatibility probe
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: testing
goal: npm-library-support
related: [10244, 10253, 10292]
---

## Problem

The published isexe 4.0.0 dynamic probe reports 0, 0, 0 where Node
reports 1, 0, 1. The standalone guest has no /bin/sh or /bin/ls.
isexe.sync uses stat and checks the file type and permissions.
A plain guest text file has mode 0644 and would still fail.

## Implementation Plan

Reuse the private standalone filesystem and npm driver setup.
Allow a validated permission mode on a private file, keeping the
default for existing strings. Supply only file metadata and empty
content for the two POSIX fixture paths. Never copy or execute host
programs, mount host directories or change host permissions.

Keep the public operation and its three inputs. Compare all results
against Node. Verify a non-executable regular file, a missing path,
a directory and invalid modes independently. Check the generated
Node sources, compilation and both benchmark lanes.

Keep the option validation and serialization in
`src/node-library/private-files.ts` and apply the mode in the existing
Node filesystem binding. The package setup supplies guest files for
both find-up and isexe. The benchmark driver stays independent of
file metadata. Check the expected native samples before timing so
a host without the executable fixtures cannot turn three negative
results into a pass.

## Results

On 2026-12-28 with Node 25.9.0, isexe 4.0.0, and the private-files
and find-up changes included, the standalone O2 module returned
**1, 0, 1** for the three seeds. The dynamic benchmark's single cold
checksum checks the missing file (0). The individual comparisons
are necessary to prove the two positive cases. Six iterations from
seed zero returned 4. The static checksum was 1.

| Phase | Static | Dynamic |
| --- | ---: | ---: |
| Prepared compile | 87.02 s | 61.05 s |
| Optimization | 23.74 s | 25.72 s |
| Wasm compilation | 91.06 ms | 175.87 ms |
| Instantiation | 38.69 ms | 35.82 ms |
| First batch | 34.43 ms | 77.00 ms |
| Cold Wasm | 72.50 ms | 109.46 ms |
| Warm Wasm | 7.49 µs | 20.59 µs |
| Warm Node | 3.84 µs | 8.98 µs |
| Paired speed relative to Node | 0.543× | 0.509× |
| Module size | 5,934,119 B | 5,934,317 B |

Another large compilation ran at the same time. Treat timing as
provisional. The guest measures in-memory file metadata while Node
uses the machine's filesystem. The private library increases code
size and the static run approached the short worker budget. Both
drivers now use the same large-graph budget as find-up.

Use DOGFOOD_ISEXE=1 with tests/issue-10301-isexe-file-modes.test.ts
to check the installed package against the dynamic driver. The file
mode, UTF-8, type, and isolation controls live in
tests/issue-10253-private-fs-for-package-graphs.test.ts.

The integration test for two instances took 104 s in a local run.
On the CI runner it crossed 180 s even with quick-build (183 s at
timeout in job 161574345515). Give this one compilation the same
300 s budget as the other Node library integration tests and read
the executable's type and mode from one stat result. Keep the four
calls, two instances, real filesystem checks and all negative cases.
This does not change the npm driver time limits.
