---
id: 10637
title: "Distinguish guest module resolution from URL and file loading"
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
sprint: current
related: [10620, 10630, 10635]
---

# Guest module formats and protocols

## Implementation Plan

- Compare require, require.resolve, import and import.meta.resolve using
  the same specifiers in Node 24.24.0 and in both WASI runtimes.
- Reuse the pinned URL scheme checks, extension rules and error factories.
  Keep resolution separate from loading and attribute validation.
- Exercise unknown and real builtins, missing files, arbitrary extensions,
  extensionless copies and unsupported URL schemes.

## Implementation

- Guest URL resolution remains independent of loading. A load-cache miss
  uses the pinned Node extension table, URL extname, protocol check and
  error factories. The CommonJS and ES loaders share the package type
  lookup. Registered JavaScript can load under a nonstandard extension
  through CommonJS while import rejects that extension.
- Use the target builtin registry to distinguish a nonexistent node: name
  from a real builtin that the program did not link. Keep missing guest
  capabilities explicit.
- Discover JSON-quoted strings in computed specifiers within the existing
  request budget. Preserve the runtime call, reject shadowed JSON, and
  defer syntax diagnostics on embedded ES bodies until their URL loads.

## Evidence and limits

The initial 119-request program exited at node:unknown on both targets
before writing its results. On their own the ten require.resolve calls
and 34 import.meta.resolve calls already matched. The initial fix completed
all 119 comparisons on standalone and linear. The comparison checks the
outcome or error class, code and message with temporary roots normalized.
Native addons and unregistered runtime JavaScript remain outside this
comparison. No overall Node compatibility rate follows from these cases.
