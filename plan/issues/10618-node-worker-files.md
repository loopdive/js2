---
id: 10618
title: "Link file-backed Node Workers as independent WASI commands"
status: in-progress
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
layer-budget-allow-built-ins:
  count: 53
  reason: "2027-01-01: Filename Workers must send the entry and process options across the existing eval channel. The existing message and worker data handling remains shared."
sprint: current
related: [10123, 10432, 10613]
---

# Link file-backed Node Workers

## Implementation Plan

- Teach workerTexts and threadedProgram in src/compiler/worker-programs.ts
  to distinguish filename and eval launches, including aliases. Keep a
  diagnostic for programs with no known source.
- In compileProject, resolve each known guest path through resolveProject
  under the same root. Pass the resolved programs to compileWithThreads.
  Preserve the CommonJS graph, the project boundary and separate caches.
- In src/stdlib/worker-threads and hostThreads, pass the file launch to
  the existing worker host. Keep workerData on the message channel and
  restrict startup to embedded modules with inherited mounts.
- Test relative CommonJS dependencies and process arguments against Node
  on WasmGC and linear, including an entry outside the root via a symlink.
  Check existing eval Workers and the upstream symlink fixture separately.

## Result

- Worker discovery lives in worker-sites.ts. compileProject links each
  guest filename once with the project's loader. The host starts the
  embedded module and receives launch arguments through shared memory.
  The Node timer binding keeps referenced ports alive until delivery.
- Node 24.24.0, WasmGC and linear agreed on the chdir case with no
  guest sources mounted. The worker saw its own cached dependency,
  arguments and environment. The project test excluded a symlink out
  of the root, a missing entry and a path used as eval text.
- The two Worker launches extracted from test-require-symlink.js
  used the unchanged symlinked.js. Both exit events were required
  on each target. The full parent still needs runtime copies of JS
  modules. File entry support here covers runCommand, the root and
  additional working directories named in resolve.workerDirectories.
  Loader selection happens at build time.
