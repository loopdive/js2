---
id: 10489
title: "Link built-in CommonJS calls in single-source Node commands"
status: done
completed: 2026-12-29
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: hard
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8815, 10429, 10436, 10487]
---

# Built-in require in a Node source command

An in-memory program.cjs compiled with the Node platform on both WASI
backends reached an unplanned call to require("node:process"). The disk
project linked the same module. A separate public sample recorded 681
missing require errors on linear. A matching error alone cannot identify
the cause or predict the number of cases this change fixes.

## Implementation Plan

- Compare compile and compileProject on an in-memory Node command, on
  both Wasm backends, and check its actual output against Node v24.24.0.
- Extract the entry call linker from src/resolve/cjs-loader-graph.ts.
  Reuse wrapperNames, linkRequireCalls and the existing shipped module
  policy. Preserve the receiver's scope and the evaluation point and
  side effects of each call. Use no disk resolution for source commands.
- Connect the source entry in src/index.ts. Keep explicit ESM, shadowed
  require, browser and unrelated scripts unaffected. Check worker_threads
  linking, cache identity, names with and without node:, unsupported
  requests, static import interop and aliases where supported.
- Run Node import and project loader regressions, compare emitted bytes for
  an unaffected command, and record unresolved dynamic loading separately.

## Result

A WASI command with the default or Node platform now links its one source
after worker discovery and before the library join. Graphs with resolutions
keep their project loader. Both paths use the same predicate for built-ins
and the existing CommonJS wrapper, including its scope analysis, loader
cache, use-site edits and failure handling. A lone command has no package
search. Its guest path uses a safe relative name or the input basename.
Explicit modules and files that declare require keep their own bindings.

Against Node 24.24.0, both backends matched path and process identity,
deferred arguments, aliases, a missing relative file and wrapper return.
Direct calls work with the default error policy. An escaping require may
still need ir: true for the unsupported computed-name branch. Arbitrary
dynamic requests, disk lookup and require.main are outside this change.
A shadow-only command stayed byte-identical on WasmGC (32,095 bytes)
and linear (51,900 bytes). No throughput measurement.

Rebuilt Node v24.24.0 parallel/test-buffer-ascii.js using the bundle
rules from js-runtimes revision 5953bc8b46463d with local esbuild 0.25.12.
The command uses quick-build and runCommand with no host preopens.
The source selects compile in the comparison's linear build script.
With the same source and settings, 8ec143b0a09839 failed at runtime with
ReferenceError: require is not defined. The patched linear build passed.
The extra linked modules increased the binary from 11,088,631 bytes
for the broken build to 28,594,085 bytes. Deliberately changing the expected
ASCII string in a separate copy failed with the same actual and expected
values as Node. A separate compileProject WasmGC check also passed.
All 27 local tests across four suites passed. This is one local reproduction. No full public or Test262 run.
