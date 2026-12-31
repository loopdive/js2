---
id: 10652
title: Train and use an explicit LLVM execution profile from the CLI
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [9357, 10549, 10561, 10642]
assignee: ttraenkler/codex
---

## Implementation Plan

At 7c1b6a60 the native driver can train during a build with a caller
callback. The CLI has no way to instrument a program, let the user
train it later and consume the merged profile in a separate build.

- Share the native option parser between executable and beside-native
  builds in src/cli/native-options.ts. In src/cli.ts plan the output
  files once, check profile aliases and publish through one writer.
- In src/native/build-executable.ts reuse the existing source selection,
  automatic training and toolchain. Move the link stages into
  src/native/execution-profile.ts. Leave ordinary parallel builds and
  the automatic training budget intact. Avoid reusing cached native
  objects when profile contents change.
- Preserve clang diagnostics in src/native/clang.ts. Verify profile
  identity across temporary directories, manual generation without
  execution, reuse on other inputs, stale profile warnings and failure
  cleanup. Document the two commands in docs/cli.md.
- Check command training, budgeted training, native caching and WASI side
  outputs with focused tests. Package performance is a separate measurement.

## Verification

Node 25.9.0, LLVM 22.1.8 on Apple arm64, base 7c1b6a60.
The CLI generated an executable without running it. Running it produced
a raw profile. The merged profile built an executable with the same
output (42). With caching off, a missing profile exited 1 and preserved
the old executable. A changed input exited 0 with seven LLVM hash warnings
and the new executable printed 4.

The 10652, 10561, training-budget, 9375 and 9915 suites passed in serial
groups (32 passed, one Linux-only skip). Running all five together had
timed out in a Vitest worker after the assertions. No package speed
comparison or full Test262 run was made here.
