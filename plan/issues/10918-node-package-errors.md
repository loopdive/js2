---
id: 10918
title: "Keep Node package failures distinct from ordinary CommonJS misses"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
task_type: bugfix
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10915, 10422]
---

# Package failures at the CommonJS call site

## Implementation Plan

- Compare Node v24.24.0 and the prepared runner on the unchanged conditional
  exports test. The parent reports MODULE_NOT_FOUND for an import-only
  export. The resolver already identified ERR_PACKAGE_PATH_NOT_EXPORTED.
- Share the proven failure classification from src/resolve.ts with
  scripts/node/tests/graph.mts. Preserve the requesting file and its
  filename space. Pass recognized failures through scripts/node/lib/commonjs.mts
  to both require and require.resolve without executing the target.
- Check lazy throws, error identity and type, package path, independent
  callers, missing files, unverified requests and valid export selections.
  Compare generated programs for unaffected requests. Run scoped tests.

## Result

The resolver shares the command loader's project-local failure checks.
The prepared graph takes the original filenames for real requests only.
A single invalid-target check handles load and lookup. Unrelated misses
still use the first-parent stack. Rejected package targets never load.

The native and prepared controls cover withheld exports, invalid targets,
missing exported files, package imports, repeated calls, empty lookups and
different packages with the same name. The first run exposed a formatting
difference for a missing exported file. Both Node 24 and 25 omit the code
from the string, while preserving it on the error object.

Both focused tests, the type check and the library generator check passed.
All 32 unaffected programs produced the same linked inputs and diagnostics.
The PR records the checks on the original Node files.
