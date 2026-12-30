---
id: 10292
title: Run find-up against the pinned npm manifests in private Node storage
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
related: [10244, 10253, 10263]
---

## Reproduction

The report at 5bf1e38372d14e records a missing execFileCallback in
unicorn-magic/node.js and a runtime exception in both find-up lanes.
The module calls promisify(execFile) on import. The synchronous search
then calls fs.statSync via locate-path. On Node 25.9.0 find-up 8.0.0
returns 1, 0, 0 for the three original samples. The last sample is an
existing directory, which the default file search must skip.

## Implementation Plan

Use the instance-local Node filesystem and child process module from
the dependent branches. In tests/dogfood/popular/setup.mjs provide just
the pinned installation's package.json and node_modules/find-up/package.json.
The latter creates the directory in the guest. Keep the same spec, operation,
inputs and namespace import in popular/operations.mjs. Share the existing
entry and driver option paths. Do not mount the checkout or allow spawn.

Check that the two private files come from the pinned install, that adjacent
packages remain unchanged, and that both performance drivers run with no
imports. Compare each sample with Node before timing. A compile or a total
checksum alone cannot establish compatibility.

## Verification

Node 25.9.0, local integration of d5619747ba800e, e6813840efbbfb and
5bf1e38372d14e. At 1,536 MiB the dynamic compile ran out of heap after
78.4 s. The npm workers use the existing large-package budget. The focused
local runs use 4,096 MiB.

In the isolated JavaScript graph the two supplied manifests created a file
and directory at the expected guest paths. The missing name did not exist.
The additional directory search returned /node_modules. Native Node and
the separately instantiated standalone dynamic binary matched on all three
original inputs (1, 0, 0). The binary had zero imports. Prepared compilation
took 78.14 s and the size policy chose -O1 (11,222,525 bytes). Nine alternating
pairs gave 17.31 µs in Wasm and 9.28 µs in Node (0.535×).

The operation uses the default cwd. On a miss, the guest starts at / while
Node also visits ancestors of the checkout. The timings are specific to
these environments and do not compare identical counts of filesystem calls.

The separate static build returned 1 for package.json with zero imports.
Prepared compilation took 82.51 s and -O1 produced 11,222,242 bytes.
The same nine-pair protocol gave 21.22 µs in Wasm and 3.05 µs in Node
(0.144×). The static search succeeds in the starting directory on both sides.

The separate public package-entry probe compiled and validated 14,970,301
bytes in 112 s. Its warnings cover exports without a host data bridge and
the bundled QuickJS runtime. The original missing execFileCallback warning
is gone. The compatibility evidence comes from the two compiled callers.

With DOGFOOD_FIND_UP=1 the catalog, bounded worker and find-up tests passed
25 of 25, including the installed-package check. The shared setup now reuses
the package manifest when the entry lives in the same scope.
