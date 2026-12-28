---
id: 10286
title: Name linked dependencies in private Node graphs without exposing their install roots
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bug
area: testing
goal: npm-library-support
related: [10257, 10283]
---

## Reproduction

The jsdom resource dispatcher reaches the Undici import after the main-thread
bindings load. The dependency resides outside the entry directory in a package
store. Its top-level read of the CommonJS filename aborts module initialization.

## Implementation

Give already linked files in a package reached by name a private identity under
a free guest directory. Use an ordinal for each installation and retain the
package suffix, so a scoped package and two installations of one name work.
Share these names with the guest metadata in both compiler and benchmark paths.
Do not mount the store, resolve new files through that identity or admit a
sibling directory reached only by a relative import. Keep ordinary programs,
browser resolution and the existing in-project path mapping unchanged.

## Verification

Run tests/issue-10286-dependency-filenames.test.ts and the private path and
filesystem controls for the parent changes. Exercise generated Wasm, a symlinked
scoped dependency, two installations, a colliding project directory, an excluded
relative import and a resolver request for an unlinked file.

The original dispatcher graph with 193 files resolves with zero diagnostics.
Both reads of the external filename use the same guest name. A graph check
alone does not establish a jsdom test pass.

## Integration with exported CommonJS entries

The loader can rebuild an exported entry when a dependency loads an ES
module. Assign names on the selected graph after visiting all imports and
before emitting CommonJS wrappers. Check the entry and an external scoped
package together, with an in-project directory occupying the usual guest
prefix. The names in the wrappers must agree with the final graph.

All 27 virtual-path and dependency-filename tests passed on Node 25.9.0
with one Vitest worker and the system temporary directory. An earlier
run placed fixtures under this repository, where its module type changed
how unmarked JavaScript files loaded and five checks failed.
