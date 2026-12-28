---
id: 10390
title: "Link the isolated Node filesystem for the TypeScript and PostCSS package probes"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [10209, 10253, 10257, 10388]
---

## Evidence

PostCSS reads Node's fs module while loading previous-map.js, even for
an in-memory parse. TypeScript 5.9.3 reads it in getNodeSystem and
uses the CommonJS filename to select its executing file. The package
entry and benchmark drivers need the same private Node modules.

## Implementation Plan

- Select the existing per-instance filesystem and Node platform for
  both packages. Share the selection with jsdom and Stylelint.
- Keep the original imports, operations, inputs, Node oracles, and limits.
  Verify that an unrelated package still uses the default resolution.
- Measure both PostCSS lanes and exercise TypeScript's transpileModule.
  Record independent compile or runtime failures separately.

## Verification

On 28 December 2026, 70 tests passed across 11 npm suites on
`8833a69398ab` with these changes. The two new tests resolve the actual
static and dynamic driver templates against a CommonJS fixture. They check
the private guest filename, the fs and path resolutions, and the absence
of private storage on the same input under Commander's settings. The
existing storage tests cover isolation across instances.

### PostCSS 8.5.35

The standard report generated at 14:17 UTC on 28 December 2026 used
Node 25.9.0, `8833a69398ab` and this driver change, before a helper
declaration moved within the same file. All 50 popular package specs,
including their functions, compared equal after the move. Reproduce with

```sh
node --import tsx scripts/generate-npm-compat-report.mjs --only postcss \
  --no-write --partial-output .tmp/check/postcss-campaign.json
```

The parent and its children took 290.71 s. The package entry compiled
without diagnostics in 75.02 s and validated at 7,341,611 bytes. Each
benchmark finished within its own 120 s process budget. Neither had
time for O1. Warm times are medians, speeds are the median of nine
paired ratios. The machine was shared with other active builds.

| Standalone Prepared IR at O0 | Static | Dynamic |
| --- | ---: | ---: |
| Prepared compile, seconds | 80.10 | 105.26 |
| Module size, bytes | 9,113,303 | 9,113,769 |
| Module compile, ms | 128.50 | 135.54 |
| Instantiation, ms | 51.06 | 23.21 |
| Cold Wasm / Node, ms | 55.90 / 14.10 | 73.92 / 19.07 |
| Warm Wasm / Node, µs | 7.696 / 0.363 | 16.431 / 0.996 |
| Speed relative to Node | 0.047× | 0.053× |

The static checksum was 1 and the dynamic checksum was 2, both matching
Node. The three dynamic inputs returned exactly 1, 2 and 3 child nodes.
These are API comparisons. No upstream suite ran in these probes.

### TypeScript 5.9.3 on the early loader

On `c5e4c763dc` with the same driver change, the standalone dynamic
probe under Node 25.9.0 on arm64 stopped in V8 with
`A single code object needs more than half of the code space size`.
The last phase was code generation. The native stack included
`InstanceBuilder::ExecuteStartFunction`, `Runtime_WasmCompileLazy`
and `NativeModule::AddCompiledCode`. The process ran for 2,837 s.
The diagnostic child had no parent enforcing the normal 2,700 s limit.

The follow-up [large-frame experiment](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10402-large-reference-frames)
identified the oversized reference frame. Compacting it allowed startup
to finish. The dynamic TypeScript 5.9.3 program with this private loader
selection compiled at O0 in 1,685.74 s. It has no imports. The artifact
(SHA-256 `fbd6f945737767c94912c44e4157539f4cd865285675f96f4ad6d84590c9e19e`)
matched Node on 143 output lengths. The subsequent
[cold-script repair](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10406-cold-unsupported-calls)
also matched the first result in nine pairs of fresh processes. These
are separate diagnostics. A complete refresh on the combined revision,
the static driver and output text equality remain unverified.

### Integration with main on 28 December 2026

After the CommonJS loader landed at `0a252281bbf4`, an independent
comparison against that commit checked all 75 specifications and all 150
generated drivers. Only TypeScript and PostCSS gain the private Node
environment. The driver sources are byte-identical. Stylelint still
uses its own seeded filesystem.

Eight selected test suites returned 81 passes, one skip and one failure.
Both standalone host-import controls passed. The old JS-host check for
`__get_process_env` also failed in a separate checkout of the unchanged
base. This change does not modify that compiler or its test.
