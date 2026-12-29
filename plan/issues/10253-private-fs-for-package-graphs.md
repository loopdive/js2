---
id: 10253
title: Opt into an isolated in-memory filesystem when resolving standalone package graphs
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: testing
goal: npm-library-support
related: [9405, 9511, 10245]
loc-budget-allow:
  # Regenerated OS binding, no change to the number of lines.
  - src/node-library/generated/node-files.ts
---

## Measurement

Stylelint's standalone benchmark starts cosmiconfig, which imports fs at
module initialization. Its first exception is MODULE_NOT_FOUND for fs.
A process-local feasibility test passed the real cosmiconfig JSON loader
in a 53-file graph with the existing private filesystem. Compilation took
57.8 seconds and the module had no imports. Writes were invisible to the
host and a second Wasm instance.

## Implementation Plan

- Use the existing shippedModule predicate for both CJS and ES imports.
  Admit only fs and fs/promises under an explicit privateFs option.
  Keep default standalone behavior, WASI, process and network access intact.
  Avoid linking a Node image missing the requested modules.
- Pass one option from resolvedProgram through both graph stages. The
  quality criterion is a single policy with no package names in the compiler,
  no second filesystem implementation and no duplicated loader logic.
- Exercise actual private file I/O, host and instance isolation and an
  unmodified package operation. Check both the default refusal and opt-in
  path, then run Stylelint through its existing public driver.

## Follow-up from the full run

The first 20,762,014-byte dynamic driver compiled in 262 seconds including
optimization. Startup advanced to the missing os.getHomeDirectory binding.
Use the guest HOME and fall back to the root of the guest filesystem.
Expose the same choice at compileProject so package entry and API probes
match the benchmark. Refuse WASI commands with that option before linking,
and exclude precompiled images without fs. Keep the two environments distinct.

The next build reached FileCache.mjs line 19, which opens package.json
relative to import.meta.url. Supply explicitly named guest text assets
through the existing givenFiles mechanism. Create the module's own URL
and paths in the IR at module initialization, using project-relative
names only. Keep the existing refusal for modules without a virtual path.

Node packages can use the global alias before invoking their public API.
Install that alias once per realm when it is referenced in a Node graph
and report it to the same capability check as process and Buffer.

On 54cb14dc plus these changes the dynamic Stylelint driver compiled in
255.37 seconds to 20,790,214 bytes. Module initialization next stopped at
unicorn-magic's promisify(execFile) from node:child_process. Process creation
is outside this filesystem policy. This is not a successful Stylelint API
run or a speed measurement. jsdom still needs separate loader and graph work.

## Integration with CommonJS entry resolution

The static entry rebuild for transitive ES dependencies from
[issue 10280](10280-commonjs-entry-members.md) needs the same filesystem
policy as the first pass. Both graph constructors now take the complete
program kind. On main f1b0a7d3 plus this change, the 16 entry tests passed.
The mixed graph test checks both settings with a CommonJS entry and an
indirect ES dependency. A control that dropped private storage only on
the second pass failed to link `fs/promises` as expected.
