---
id: 10624
title: "Require precompiled ES modules from the WASI filesystem"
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
related: [10620, 10575]
---

# Require ES module copies in the guest

## Implementation Plan

- Extend the existing project-relative registration and exact source check.
  Produce synchronous module factories through the existing IR compiler.
- Link relative imports from the guest path, keeping ES module state separate
  from CommonJS cache entries. Check the graph for top-level await before
  executing user code.
- Compare the pinned Node fixtures, namespace interop and cache behavior
  with native Node 24 on both Wasm targets.

## Result

The command loader now accepts registered .mjs templates and .js templates
with ES module syntax. Linking resolves relative dependencies against the
guest file URL, checks named ES imports and rejects top-level await before
evaluation. Export getters share a module instance across importers. Direct
require calls use the existing CommonJS cache, including rollback on failure.

The compiler parses the source once for module classification and CommonJS
wrapper analysis. Both formats share the wrapper validator and source table
generator. Commands without ES templates omit the ES module loader.

- The earlier command stopped on the first .mjs request. Both targets now
  match Node 24.24.0 on five requests against pinned Node fixtures. These
  compare paths and values or error codes.
- Eight command and runner tests passed. The command checks live imports,
  shadowing, import.meta.filename, namespace shape, module.exports overrides,
  cache eviction, indirect top-level await and repeated failures.
- The original Node tests for explicit __esModule and repeated require
  after a top-level await failure passed on both targets with the standalone
  Fetch integration from #10305.

### Package dependencies and JSON imports

Select packageResolve, moduleResolve, finalizeResolution, createImportMetaResolve
and the import attribute checks from the same pinned Node checkout as the
CommonJS resolver. Both loaders share the package reader, file probes and
package entry lookup. Node's import and require conditions remain independent.

A JSON import with a type attribute uses the CommonJS cache for a plain
file URL. A query or fragment keeps its own identity. The URL and requested
type select a job before validation, as in Node's LoadCache.

A CommonJS lookup of a filename already cached by an ES import does not
create a relative resolution cache entry. The command regression exercises
both orders after deleting the target in the guest.

Initially both targets exited at the first package import. After adding
the Node resolver, both matched Node 24.24.0 on all 35 requests, including
33 import.meta.resolve comparisons in one module. The extended harness
compares 48 requests with JSON, cache cases and three unmodified fixtures
from Node. It compares paths and values or exception codes. The separate
CommonJS matrix covers 435 requests. These counts describe the harness
and do not count as individual upstream tests.

### Star exports and namespace linking

A template records local names, indirect references and star edges. The
guest resolves binding identity after finding the URLs of all dependencies.
The linker compares each originating module and local binding. Distinct
bindings conflict even if they hold equal values. Names with conflicts are
omitted from a namespace. A named import of a conflict fails before any
module body executes. The error identifies the conflicting dependency even
when reached through another barrel.

The linker reuses completed acyclic branches. A partially traversed cycle
cannot supply cached names for another root. The command uses the existing
CommonJS export analysis and follows its re-exports from the guest copy.
Only projects with ES templates need this extra CommonJS metadata.

The original Node require-and-import fixture previously failed during
registration. The comparison covers both original loaders and 24 further
requests. Replaying in reverse and interleaved orders also checks the
source of nested diagnostics with different entries already in the cache.

Experimental text imports and unregistered JavaScript
remain outside this change. Namespace properties use getters and do not
implement every exotic object descriptor. There was no new Test262 run or
full Node census.
