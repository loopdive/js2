---
id: 10601
title: "Link createRequire from a different guest filename"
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
related: [10547, 10595, 10599]
---

# Link createRequire from a different guest filename

## Implementation Plan

- Find the Node binding and infer finite guest addresses with the existing
  request analysis. Evaluate each original argument at runtime.
- Resolve calls relative to each synthetic parent. Share the lazy loaders
  and the command cache, keeping the parent outside the cache.
- Check aliasing, independent bases, lookup, parent identity and map
  selection on both WASI backends against Node.

## Result

The unmodified Node package map suite passes 21 of 23 subtests on
each WASI backend with 21 registered eval commands. The parent still
uses the separate fetch integration. Both remaining launches depend
on filesystem changes after the parent starts.

Commands reading only cwd from the launch context use the small
WASI system library. Requests for the eval environment or argv use
Node process initialization.

## ES module forwarding

An ES module can use a named createRequire import and export the same
binding. The linker follows direct re-exports, local aliases, star exports
and default exports back to the callers. It records each public name
once per module, so cyclic star exports terminate. Explicit exports
take precedence and a star excludes the default. Mixed declarations
keep unrelated Node imports and exports. It uses the
calling module's guest URL for import.meta.url. The IR reads the same
guest filenames without enabling a private filesystem.

The two-directory regression failed with a missing import.meta.url
before the guest paths reached IR. Both WASI targets now return 19,
checking the resolved filename, both loaded values, shared cache,
binding identity and a shadowing parameter. The chain test checks
the cache before the first load. The graph test includes a cyclic
pair with explicit shadowing and an unrelated dependency.

The static CommonJS rewrite used to turn calls to a local require
into eager imports in Node's test-esm-require-cache.mjs. Its final
counter alone cannot detect this. The rewrite now consults lexical
bindings before moving a call, including calls inside a block.
The command still needs statically discoverable requests.

## File URL parents

The linker follows Node URL constructors and conversions for import and
createRequire. A plain require still expects a string. The generated
loader passes the runtime argument through Node's createRequire and
fileURLToPath before matching the resulting guest filename. Both guest
package lookup and the linked loader use the same Node declarations and
error adapter. Known string-only callers avoid the extra URL imports.

The original test-module-create-require.js and its multibyte counterpart
previously linked no experimental.json. The graph now includes the
correct file for each parent, including the nested directory 新建文件夹.
The generated address helper agreed with Node 24.24.0 on 14 inputs,
including invalid argument types, error codes and messages. This check
ran in JavaScript. Unbounded addresses still need a runtime loader.

## Calls through references to a created require

Follow calls through constant aliases and extracted resolve and paths
functions. Preserve the synthetic parent of each function, including when
several parents live in one file. Use the same guest argument checks for
loaded and extracted functions. Verify against Node with both WASI targets
and check that lookups alone never evaluate their target.

### Implementation and evidence

The command linker now follows const aliases, extracted methods and
parameters of local helpers. The same receiver analysis serves path
builders and created require calls. A lookup can supply a filename to
another parent without loading the target first. Directory discovery
shares Node-style guest paths for whole lists and indexed reads. Unknown
strings still stop at the guard. The guard now reports invalid primitive
arguments through the appropriate Node TypeError for each method.

During development, 67 of 68 selected command inputs matched Node 24.24.0
on both Wasm targets. The other comparison sliced the last nine characters
from the filename to obtain its directory. At the guest root this gives an
empty string instead of the slash returned by resolve.paths. The normalized
comparison, the filename comparison and the subdirectory control all
matched and are included in the 67. The earlier graph-only checks of
test-module-create-require.js and test-module-create-require-multibyte.js
were extended to actual execution. Both originals passed natively and
on both WASI targets. The first already passed before this change.

The candidate budget still applies. Unknown names, runtime code generation
and general tracking of function references across module boundaries
remain open.

## Exported require functions

Track exported loaders through ESM and CommonJS edges. Resolve from the
original parent, evaluate request names in the consumer and share the
command cache. Preserve the real wrapper record for an ordinary require
and keep synthetic parents outside the cache.

### Results

The linker follows direct, named, namespace, destructured and forwarded
bindings. A shared lookup generator now serves the wrapper and created
functions. The request analysis also recognizes a string replacement
and the first or last item of a fresh split. Unknown names still use
the existing guard. Files created after compilation remain out of scope.

- All 28 comparisons with Node 24.24.0 matched stdout and exit status
  on standalone and linear. In 27 cases the old graph omitted the loaded
  file. The lookup-only case still links no executable target.
- The unmodified Node test-require-module-conditional-exports-module.js
  graph now links all seven package branches in the expected order of
  conditions. The two existing createRequire graphs are unchanged.
- 31 focused tests passed across three suites with 33 filtered out.
  Full Node and Test262 runs remain outstanding.
- The 17-file graph checks produced identical programs before and after
  this change. The median paired CPU ratios over 60 alternating pairs
  were 1.001 for plain requires and 0.969 for repeated created calls.
  A Node test was compiling concurrently. These measure project
  resolution only and do not establish an HTTP throughput change.
