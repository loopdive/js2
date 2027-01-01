---
id: 10575
title: "Load CommonJS files written in the guest and honor disabled require(esm)"
status: done
completed: 2026-12-30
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
sprint: current
related: [10373, 10422, 10572]
---

# CommonJS guest files and disabled ES loading

## Implementation Plan

- Compile literal JavaScript written with fs.writeFileSync as CommonJS
  factories. Check guest file contents before loading. Keep unsupported
  content observable even when the program catches a loader error.
- Resolve file and directory requests against the guest filesystem. Share
  cache, parent links, error cleanup and lazy evaluation with linked files.
- Recognize Node's switch for disabling require(esm). Use Node's own error
  constructor at the load site and keep filename lookups independent.
- Compare original Node tests and targeted counterexamples with Node 24.

## Verification

Node v24.24.0 and the compiled test runner both passed the unmodified
`test-require-unicode.js`, `test-require-enoent-dir.js` and
`test-require-mjs.js` from `test/parallel` at revision
`5ce7963b998f5e944b6f18def1dbe23e7e2e164d`. The last case uses
`--no-experimental-require-module`. A separate negative control caught a
load error in user code and still reported the unsupported source. The
Windows-only long path case printed the same skip in both environments
and does not count as a pass. The runner originally classified this exact
TAP message as a failure. The five occurrences in the pinned Node suite
are guarded by `!common.isWindows`. Both documented spellings now count
as platform skips only after a clean finish. Missing dependencies, errors
and other skip reasons keep their previous verdicts.

The graph preflight for 24 require tests now has 22 files without missing
mandatory modules or unverified operations. This includes the Windows skip.
A dynamic import and the preserve-symlinks switch remain visible gaps.

## Scope

This change is in the Node test runner. Each source can supply up to 64
distinct literal writes of at most 65,536 UTF-16 code units each. A matching
guest file selects the precompiled wrapper at load time. An arbitrary new
source, a native addon or an unsupported package entry remains a reported
gap. Resolving a filename and reading a cache hit do not execute the body.
The workerd command has its own static linker.
