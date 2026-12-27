---
id: 10041
title: "Run ESLint Linter.verify with guarded dynamic function bodies"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [8054, 8907, 9132, 10029, 10048]
---

## Problem

The ESLint 10.0.3 standalone benchmark on 94e41e06677ce2 refuses
`import(fileURL.href)` in lib/config/config-loader.js. The performance
driver lives in the installed package, which makes the resolver key
the loader as application code. A computed import in it may then read
the synthetic typed benchmark entry as a namespace. A second problem
is that a worker which has finished its partial still reads every past
npm-compat report from git before it exits.

After #10029 preserved package ownership, the imported validator generator
still needed to compile the body it constructs dynamically. #10048 owns
the shared worker limits and the partial history fix.

## Implementation Plan

- Separate the driver's directory from the verified installed package.
  Keep native and compiled imports on the same entry. Keep the upstream
  suite rooted in the installed package.
- Keep partial workers out of the coordinator's history work.
- Exercise the real pinned graph and a small executable package with a
  computed import, and measure the standalone benchmark again.
- On current main recheck the resolved keys after #9801. Measure the public
  eslint/universal Linter with the same semi input, options and expected
  diagnostics as the normal entry. Keep the whole-package check on lib/api.js.
- Test whether the dependency that builds a validator with Function can use
  candidate texts observed from a real native run. Match the exact parameters
  of imported sites, keep their observations separate from entry inference,
  and guard the callee and every argument at execution. Check unknown bodies,
  shadowing, repeated observations, literal fallback and both backends.
- Require the complete, unchanged lint operation to agree with the native
  result. A compiled graph alone is insufficient evidence of API success.

## Verification on the ESLint graph

The transferred full-entry probe on 94e41e06677ce2 took 555 seconds
and had six abort bodies. ESLint 10.0.3 exports the same Linter class
through eslint/universal. The benchmark and the separate API check
use that public entry. The full package-entry check still uses lib/api.js.

On f723a4f38100 with the guarded candidates, the unmodified graph of
472 files compiled through Prepared IR in 782.13 s with no host imports
and no abort bodies. A separate process recorded the strings passed
to Function by Ajv, eleven parameter arguments and a 10,001-character
body. No result or precomputed diagnostic enters the compiled program.
Unobserved bodies keep the regular unsupported-operation path.

The unoptimized module measured 33,649,342 bytes. Binaryen took 36.87 s
and emitted 30,101,111 bytes at O4. Both modules returned 0, 1, 3 and
11 diagnostics when asked to lint that many inputs with the semi rule.
The native control with a semicolon returned no diagnostic.

Three fresh Node 25.9.0 processes ran all six orders equally often, each
with 24 warm-up and 24 measured batches of 23 documents. For the 1,656
measured documents per variant, pooled medians per document were 210.04
microseconds for Node, 1,035.18 for raw Wasm and 1,125.35 for O4.
Median paired throughput relative to Node was 0.208 and 0.197. The
variation does not establish a timing benefit from O4. These local
results do not change the published package score.

The independent workload probe compiled in 765.209 s within its 900 s
limit. It emitted 33,649,234 bytes and validated. Both native and
standalone reported exactly one diagnostic with ruleId semi and
messageId missingSemi. The full package entry remains a separate check.

On the integration with the two prerequisite changes, 88 tests in
nine focused files passed along with typechecking. These include the
literal retry, bounded profile and cross-module controls. Three earlier
35-second timeouts in the module tests passed on an isolated rerun and
again in the combined run with a 120-second local test timeout. No
repository test timeout was changed.

After integrating c6ae3daf, the regular probe needed its compiled adapter
and the numeric Prepared driver had no import manifest. A real child process
reproduced the resulting TypeError. Instantiating that driver without host
imports and calling its initializer now returns 19 from an imported dynamic
function. The project clock, package performance and observed function
suites pass all 19 controls. Earlier full graph timings remain separate.
