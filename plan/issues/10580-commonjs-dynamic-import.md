---
id: 10580
title: "Link dynamic ES imports from CommonJS on the Node library"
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
related: [10409, 10572, 10575]
---

# Dynamic ES imports from CommonJS

## Implementation Plan

- Resolve bounded relative paths and file URLs from each CommonJS caller.
  Retain the original argument evaluation and guard the result against
  the linked requests. Keep unknown imports visible in the verdict.
- Reuse the IR module graph, Node library, guest cache and job queue.
  Run the CommonJS entry after initializing the module loader.
- Compare lazy evaluation, identity, unexpected requests and Node's
  original iterator deletion test with native Node.

## Conditional package imports

- Respect Node's ordered import conditions for WASI commands, including
  module-sync and package imports that redirect to another package.
  Retain the distinct bundler and web condition sets.
- Resolve finite package requests from the module containing import().
  Follow exported helpers across aliases and re-exports with the same
  binding traversal as CommonJS loaders. Keep invocation asynchronous
  and leave unknown values behind the existing runtime guard.
- Compare static and dynamic package choices with Node 24, including
  the original conditional-exports tests and conflicting nested packages.

### Implementation and evidence

Node WASI commands use Node 24's default ESM conditions. Web and
ordinary library builds retain the bundler conditions. One matcher
handles package imports and exports. It keeps manifest order, treats
null as blocking and prefers exact entries over wildcard patterns.
Package scopes are cached for each resolver.

The reverse graph walk and argument collection now serve both exported
requires and exported dynamic import helpers. The graph links finite
requests from the module containing the import. The existing IR import
operation controls evaluation and namespace caching.

- The original Node test-import-module-conditional-exports-module.mjs
  passed on standalone and linear. The selected targets improved from
  3/7 to 7/7 for static imports and 0/7 to 7/7 for dynamic imports.
  Its companion CommonJS test has an unchanged 20-file program graph.
- Node 24.24.0 and the resolver agreed on 288/288 generated manifests,
  including 64 blocked requests, up from 123/288 on the preceding tree.
- The focused suite passed 15 tests with 13 excluded by the filter.
  All 41 command scenarios matched stdout and exit status on both targets.
- Custom conditions, native addon execution, arbitrary runtime paths,
  and complete Node and Test262 runs remain outside this evidence.
- Sharing the cached manifest across subpaths left all 43 serialized
  programs identical, covering the 41 examples and the two Node tests.

## Invalid package targets

Use the pinned Node loader as the oracle for invalid targets, manifest keys and alternatives. Distinguish invalid candidates from missing files and explicit null. Keep error paths in the guest and verify lazy delivery on standalone and linear. Compare require and require.resolve with import from the same package.

### Package errors and fallbacks

Use the native CommonJS lookup already used for linking. Record known
package errors by specifier and caller and instantiate them at the call
site. Keep the path on a missing package target and preserve the original
error type. The command keeps unavailable native addons explicit.

For ES imports use one ordered selection for imports and exports. Invalid
targets can fall through an array. A valid target commits the choice
before URL finalization or a filesystem check. Preserve the package that
selected a redirect and the original importer for URL diagnostics.

- Compared 91 distinct literal package requests from Node 24.24.0's
  test-esm-exports.mjs and test-esm-imports.mjs in both modes. CommonJS
  resolution improved from 33/91 to 91/91 and ES resolution from 57/91
  to 91/91. These are individual lookups with fixture parents, not full
  executions of those two test files.
- All 288 generated manifests still agreed with Node. The 43 programs
  from the conditional import comparison retained identical graph hashes.
- Nine command programs exercised 36 requests each through require,
  require.resolve and import. All 108 observations matched native Node
  on each backend, including the exit status and normalized output.
  Deprecation warnings were excluded.
- Custom search lists for invalid targets, arbitrary runtime names and
  native addon loading are outside this comparison.
