---
id: 10314
title: Run the which.sync compatibility workload on a controlled search path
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
related: [10244, 10253, 10301]
---

## Problem

The published which 7.0.0 entry validates, but the API probe reports a
WebAssembly exception. A standalone environment has no access to the
host's PATH or its executables. Three misses would be a false success.

## Implementation Plan

Diagnose the exception under tests/dogfood/popular/operations.mjs
and tests/dogfood/popular/setup.mjs with the existing isexe private
filesystem. Keep which.sync and all three command names. Provide equal,
controlled search conditions including executable and missing cases.
Do not expose, read or run host executables. Verify all public API
results against Node and run a real dynamic Wasm loop. Exercise the
static and dynamic benchmark specifications and check unsupported
fixtures remain visible.

On f6527e06 the 3,847,957-byte unoptimized dynamic module validates
without imports and throws during instantiation. The Wasm call trace
ends in `require` constructing an error. The first call from the
published isexe CommonJS entry, `require("node:fs")`, reaches the
generated unconditional `MODULE_NOT_FOUND` branch. Its following
`node:fs/promises` dependency is unavailable too.

Use the isolated Node platform for the entry and both drivers. Pass
the same repository-relative search path to which.sync in every call.
Create empty Node fixtures under `.tmp/npm-popular/which-bin-v1`
and mirror their modes at that path below the guest root. Share
immutable cache setup, mode projection and executable sample
preconditions with the existing packages. Check the two positive
cases, a missing command and an existing non-executable independently
of the aggregate checksum.
Append an exact path and null check to the test driver only and
exercise it in the cold JavaScript bundle and in the same Wasm module
as the benchmark loop.

The original absolute path had 178 characters on the test machine.
The guest's relative path had nine. On the same Node installation
and files, nine alternating pairs of 3,000 lookups gave 5.37 and
4.01 µs respectively, a paired median penalty of 25.5%. The speed
comparison below uses the new 29-character path for both runtimes.

## Verification

On 2026-12-28 on Node 25.9.0, both generated JavaScript drivers
passed with an empty PATH. The public which 7.0.0 API received the
same relative path on all nine observed native, static and dynamic
calls. npm warned that this Node version falls outside the declared
engine range of which 7.0.0.

On 5a1aa614 plus this change, the installed package, bundled JavaScript
and import-free Wasm returned the exact relative paths for `node` and
`npm`, and null for both the missing command and a separate mode-0644
file. All fixture files were empty. The extra test export rejected a
deliberately swapped path. The dynamic loop returned 1, 0, 1 for the
three seeds and 4 for six calls. An invalid command still threw.

Under concurrent load the first dynamic run took 142.40 s for code
generation alone, beyond the previous 120 s worker limit. The two
existing private filesystem probes for find-up and isexe already
had the package-entry budget. Reuse that budget for entries that
explicitly enable private storage. Comparing all 78 package settings
before and after changed only which.

The warm Node worker calls the installed package against files on
disk from the repository root. Cold JavaScript runs the bundled
program in a fresh Node process with the same private in-memory
filesystem as Wasm. In separate checks, disabling only the guest
`node` file changed the bundled results to 0, 0, 1. Disabling only
`npm` yielded 1, 0, 0. Adding the missing command yielded 1, 1, 1.
The native results stayed at 1, 0, 1 throughout.

## Bounded report with identical search paths

The focused `--only which --no-write` report at 08:36 UTC on
2026-12-28 compiled and validated the 8,263,956-byte package entry
in 110.47 s. It retained one warning about QuickJS in the linked
Node library. Both drivers completed at O2. All three dynamic inputs
matched Node individually. The first dynamic checksum was zero
because that seed selects the missing command.

| Metric | Static | Dynamic |
| --- | ---: | ---: |
| Prepared compile | 83.83 s | 55.41 s |
| Optimization | 31.13 s | 25.77 s |
| Module size | 7,245,062 B | 7,245,502 B |
| Cold Wasm | 79.41 ms | 91.50 ms |
| Cold bundled JavaScript on Node, private files | 10.32 ms | 11.04 ms |
| Warm Wasm | 22.14 µs | 25.24 µs |
| Warm installed package on Node, disk files | 3.32 µs | 4.86 µs |
| Median of nine paired speed ratios | 0.150× | 0.160× |

Dividing the two separate warm medians for the dynamic run gives
4.86 / 25.24 ≈ 0.193×. The report divides Node time by Wasm time
within each alternating pair, then takes the median of those nine
ratios. That preserves the pairing and gives 0.160×.

These are local measurements under concurrent load. The earlier
module failed at startup, so it provides no speed baseline.

Set `DOGFOOD_WHICH=1` for `tests/issue-10314-which-private-path.test.ts`
to check the installed package, cold bundle and dynamic Wasm loop.
All four checks passed. The two-export test took 762 s under load.
All 53 package setups matched the lockfile versions and tarballs.
