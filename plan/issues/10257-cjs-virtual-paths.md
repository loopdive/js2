---
id: 10257
title: Resolve private CommonJS filenames and relative worker paths without loading the target
status: done
completed: 2026-12-28
assignee: ttraenkler/codex
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: compiler
goal: npm-library-support
related: [8815, 10253]
---

## Reproduction

The generated loader of jsdom 30.0.1 resolves the synchronous XHR worker
path at module evaluation time. Under the private filesystem, the loader
still generates an unsupported call for require.resolve in
lib/jsdom/living/xhr/XMLHttpRequest-impl.js. The stylesheet path in
lib/jsdom/living/css/helpers/computed-style.js also needs __dirname.

## Implementation Plan

- In src/resolve/cjs-loader-graph.ts, use the canonical project root and
  the resolver's actual require resolution for an explicitly private graph.
  Derive virtual filenames with the same helper as import.meta. Reject
  escaping paths including symlink escapes. Keep the resolved file out
  of the dependency graph unless it is also required or imported.
- In src/cjs-module-loader.ts, use the existing wrapper binding analysis
  and edit pass. Handle unshadowed __filename and __dirname including
  shorthand object properties, and direct require.resolve calls with a
  single literal relative name. Preserve the existing unsupported cases
  and avoid changing web or default graphs.
- Exercise resolution, lexical shadowing, exclusions and the actual
  standalone Wasm output in tests/issue-10257-cjs-virtual-paths.test.ts.
  No host path or worker code may be embedded. The worker must not be
  evaluated, even when resolving it succeeds.

- Cover the public CommonJS entry rewritten as an ES export as well as
  generated loaders. Collect static imports and known calls before
  substituting guest path values. A computed require must not gain an
  import edge. Keep delete of a wrapper binding unsupported, including a
  parenthesized operand. Allow a read of the receiver of a property delete.
  Exercise both forms of the entry when the graph must be rebuilt.

## Verification

CommonJS and ES metadata share the mapping from canonical project files
to guest paths. A same-name dependency outside the project forces a graph
key change. The standalone probe still returns the original guest names
and neither the source graph nor the binary contains the physical root.
The original refusal persists for a replaced, deleted or escaped resolver.

All 20 new tests, 77 existing CommonJS tests, three same-name project tests
and three focused private filesystem controls passed on Node 25.9.0. The
original jsdom 30.0.1 XHR and computed-style files resolved their private
worker and CSS paths in isolation. No worker module entered that graph.
This is a resolver check only. No full jsdom benchmark was run here.

## Integration with the private filesystem

At parent `8259ff55`, a CommonJS entry may need a second graph when an
ES dependency appears. The rebuilt graph must retain the original virtual
root. Both passes that determine the environment now use the graph
returned by `build()`. The new control checks `__filename` and
`require.resolve` in a child module with storage enabled and disabled.
It also verifies that the resolved worker stays outside the graph.

The loader, entry-member and virtual-path suites passed 114 of 114 checks.
In the first run, 17 of 18 private storage checks passed. The instance
isolation case exceeded its 180 s limit, and Vitest reported a worker
communication timeout. An isolated Vitest retry also exceeded 180 s.
Running that same test body directly under Node 25.9.0 with strict
assertions passed all 11 checks in 159.36 s (58.20 s CPU). This separate
diagnostic covered the import list, guest paths, instance isolation and
the absence of a host file. The repository timeout is unchanged.

## Exported entry follow-up

The independent review reproduced unresolved names in an exported
CommonJS entry. The new test failed on the private root filename before
the change. The first revision shared edits with the generated loaders
and passed 57 checks. Further review reproduced two more problems.
Substitution before the export rewrite turned a computed require into
an absolute import. Deleting a wrapper binding became deletion of a
literal, changing the result of the expression.

Identify imports and linked require calls before substituting private
values. Only replace reads of the two wrapper names, including a read
as the receiver of a property delete. Replaced resolvers and shadowed
names stay intact. Four of the five new controls failed before the fix.
All pass with the correction. On Node 25.9.0 the three suites for virtual
paths, aliases and JSON initialization passed 62/62. The loader, entry
member and LinkeDOM binding and lock suites passed 98/98. The TypeScript
7 typecheck, lint and formatting passed.
