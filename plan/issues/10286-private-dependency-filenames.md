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

## Implementation Plan

Give already linked files in a package reached by name a private identity under
a free guest directory. Use an ordinal for each installation and retain the
package suffix, so a scoped package and two installations of one name work.
Share these names with the guest metadata in both compiler and benchmark paths.
Do not mount the store, resolve new files through that identity or admit a
sibling directory reached only by a relative import. Keep ordinary programs,
browser resolution and the existing in-project path mapping unchanged.

The review on f0a94f54 found two ways to get the wrong identity. In
`cjs-loader-graph.ts`, record only linked package edges. A speculative
re-export lookup, including one for a shadowed `require`, must never qualify
a package. Emit local CommonJS wrappers first so the existing path resolver
can reserve its successful `require.resolve` answers without a second lookup.
In `dependency-filenames.ts`, reserve their guest directories alongside
the graph and explicit private filesystem names before naming external
files. Keep one path validator and one wrapper emitter. Test resolution-only
files in an exported entry and a generated loader, seeded files, and a
relative import with and without a shadowed re-export.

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

## Review checks, 2026-12-28

The exported entry, generated loader, seeded file and shadowed re-export
reproduced four wrong names on f0a94f54. A nested import also checks
that packages retain their discovery order and generated facades do not
acquire filenames.

All 32 tests in the virtual path and dependency filename suites passed
with one Vitest worker in the system temporary directory (exit 0).
A broader run including private storage, CommonJS entry members and
module aliases reported 90 of 90 tests passing but exited 1 because
the Vitest worker timed out reporting `onTaskUpdate`.

With the current jsdom 30.0.1 fixture and Node 25.9.0, resolving the
resource dispatcher on f0a94f54 and with the fix produced identical
serialized programs, file order and import edges. Both had 194 files,
182 guest names and zero diagnostics. The SHA-256 of the serialized
program was `cb9b3b609aabe00fa2481567ac0db993fb8f6bf65d72bac5477726b62ef53e8c`.
Six alternating pairs of resolver calls measured median wall times of
1,642 and 1,503 ms respectively. Each version was faster in three pairs.
This only checks graph construction and shows no clear speed difference.
