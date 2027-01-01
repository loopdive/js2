---
id: 10620
title: "Load precompiled CommonJS sources copied into the WASI filesystem"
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
related: [10575, 10606, 10618]
---

# Load CommonJS copies in the guest

## Implementation Plan

- Extract the shared load, moduleRecord and makeRequire functions from
  scripts/node-lib/runtime/commonjs.js. Reuse written-modules.js with
  both the runner and WASI filesystem operations. Resolve packages from
  the new directory, including symlinked node_modules and JSON entries.
- Register project-relative source files with resolve.guestCommonJs.
  Validate the project boundary and parse each entire CommonJS wrapper
  before adding it to the private cache module in cacheSource.
- Route unlinked CommonJS require and resolve calls through the same
  registry as linked modules. Reuse its cache, children and main record.
  Leave projects without registered sources unchanged.
- Compare Node 24, WasmGC and linear for copied files, dependencies,
  cache eviction, mismatched contents, and the original symlink fixture.
  Check the existing test-runner loader independently.

## Result

WASI commands can register project-relative JavaScript templates for copies
whose filenames are only known at runtime. The runner and the command now
share the loader and file resolver. The generator emits the small CommonJS
runtime separately. Moving it left the emitted loader text identical with
and without preserved symlinks.

- The original Node 24.24.0 test-require-symlink.js passed natively and on
  both Wasm targets with the separate Fetch integration from #10305. The
  harness registers six template files and projects the script and Worker
  launch paths at build time. Both Workers started on each target. The test
  created and removed its temporary directory in the guest.
- Without the integration, both targets resolved the fixture from its copy.
  Changing the guest contents selected the alternate version or stopped
  execution for unregistered JavaScript. Eight focused tests passed across
  the command and runner suites.
- Checked formatting, generated outputs, type checking, compiler budgets,
  dead exports, boundary inventory and lint. No Test262 or census rerun.

### Package resolution in runtime copies

The command generator now takes Node's package target selection, pattern
ranking, imports, package self-references and directory entry lookup from
the pinned library. It uses the existing outline and primordials generators.
The adapter supplies guest filesystem probes and uses the caller's filename.
The nearest scope reader is shared with the module format check.

Before the change only 1 of 41 package requests agreed with Node 24.24.0
on each backend. Both targets now match all 75 requests in the expanded
comparison, including the original 41. Each row compares both the resolved
filename and loaded value or the error code from each operation. The harness
uses Node's pkgexports fixtures and additional guest packages. These are
request comparisons, not complete Node test files. The 14 deprecation codes appeared
in the same order on both backends and on Node. The optional guest resolver
links URL and warning support, increasing image size.

Keep successful file probes during synchronous entry evaluation. Later
package lookups probe the filesystem again. A previously loaded module
survives deletion until its cache entry is evicted.

New JavaScript bodies still require registration. User-supplied export
conditions, loading ES modules from guest copies and previously unknown
Worker programs remain outside this scope.
