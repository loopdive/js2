---
id: 10976
title: "Link dynamic Node builtins and trace imports in WASI project graphs"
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
related: [10580, 10962, 10971]
---

# Dynamic imports for Node commands on WASI

## Baseline

With 44ac4fed6bb0 a project that dynamically loads path and node:path
and catches a missing package passes all 13 channel events on Node
v24.24.0 (exit 23). WasmGC and Linear both compile, then fail with
TypeError: Cannot find module (exit 1).

## Implementation Plan

- Resolve finite choices of supplied builtins alongside project files and
  package failures. Use the existing Node library and namespace cache.
- Reuse the graph's detection of diagnostics_channel and tracePromise.
  Preserve the caller's guest URL, requested spelling and result or error.
  Keep conversion and argument evaluation outside the trace.
- Keep the private CommonJS loader out of the public namespace. Validate
  the options object and its getters before diagnostics and the Node
  builtin attribute restrictions within the traced operation.
- Compare native Node, WasmGC and Linear on aliases, load order, missing
  packages, local modules, subscription changes and dynamic-only use.
  Exercise the existing project importer and its negative controls.

## Results

The source scanner and the library linker share visitImportCalls. The
project graph keeps import edges lazy and the existing module facade
owns the namespace. Only programs combining require with a whole
namespace get a separate private loader. Generated helpers now live in
node-import-helpers.ts. Only projects using builtin options track the
untyped jobs by URL.

- Both original Node v24.24.0 test files for module.import, success
  and error, exited 0 natively and on both WASI backends. They ran
  directly as commands from the pinned test tree at 5ce7963b998f.
- Both new tests passed on native Node v25.9.0, WasmGC and Linear.
  They check 13 channel events, context and error identity, getter
  failure, cache hits, unsupported attributes, the private loader,
  and a computed choice between an ES file and a builtin.
- All nine #10580 package and dynamic import controls passed.
  The older #3494 suite outside Node had the same seven failures
  among 14 cases on 6228d556ae9e and with this change. The failing
  names and messages matched. Three requests fail to compile, three
  resolve where the test expects rejection, and one expects a removed
  host import. Those tests are unchanged.
- Type checking and lint passed. No full Node suite or Test262 run.

This covers linked Node projects on WASI. Unknown computed requests,
registered guest file loaders and general loader hooks remain separate.
