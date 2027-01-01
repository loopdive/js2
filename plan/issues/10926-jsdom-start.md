---
id: 10926
title: "jsdom as a whole package stops at its start"
status: done
assignee: ttraenkler/npm
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: node
language_feature: compiler-internals
goal: npm-library-support
sprint: current
related: [10882, 10867]
---

# jsdom as a whole package stops at its start

With issue 10882 jsdom 30.0.1 compiles as a whole and V8 loads the module (2027-01-01). Its start needs more of Node than
the parts that the compatibility page tests: undici 8.9 and the window read names when they load.

## Implementation Plan

- `process.versions.icu`: "js2 does not provide" at the load of undici (`lib/web/websocket/util.js`). js2's Node is one
  without ICU (`hasIntl` is false), and such a Node has no `cldr`, `icu`, `tz` and `unicode`. They are `undefined` now.
- `import * as ns` of a CommonJS file lacks Node's name `module.exports`: jsdom has 7 names in Node and 6 here.
  `commonJsFacade` can add it for the run of Node's own tests. `CjsLoaderGraph.importTarget` asks for it for programs made
  for Node too.
- `MessagePort` (PR 10642) and `node:worker_threads` without threads (issue 10925) come from the lane of the Node library.
- jsdom reads `browser/default-stylesheet.css` beside its code when it loads. With `privateFs` the graph now takes such
  text files of installed packages into the private filesystem (`src/resolve/package-data.ts`): every constant
  path that the code makes of `__dirname` (joined, added or in a template, whatever reads it), inside the same package. Files of the program itself, of other
  packages and hidden ones (`.env`, `.npmrc`) stay out.
- `require.resolve("./xhr-sync-worker.js")` in jsdom names a file that no module loads; it ended the program. A file of
  the same package now has its name beside the asking one (`CjsLoaderGraph.dependentPaths`), without being loaded.
- `new JSDOM()` hands the global `console` to `forwardTo(anyConsole)`, which reads `Object.keys(anyConsole)`. js2's own
  console does not know all its keys and ended the program. Whether a program needs Node's own `console`, `performance`
  or `navigator` is now read off its syntax tree for all three (`src/node-library/further-use.ts`): the object is followed
  into variables, properties and parameters, and a member that js2's lacks, a computed key or a walk over the members
  needs Node's.
- `createWindow` reads `global[name]` for the names in `js-globals.json`. Node's library makes the name `global` by
  `globalThis.global = globalThis`; `globalObjectTest` (`src/ir/realm/global-names-by-key.ts`) takes such a name for the
  object in every file, and a key that is only read may be `globalThis` itself.

Target structure: `package-data.ts` knows which files belong to a package and what they are called, the loader graph only
asks it; package roots come from `installation` (`dependency-filenames.ts`). `global-names-by-key.ts` has one list of
spelled names for reads, and the one rule that leaves `globalThis` out sits with the writes. Accepted when a fresh review
finds no second way to a package root and ordinary programs keep their bytes.

## Result

jsdom 30.0.1 with all its packages: 37 minutes with `prefer: "quick-build"`, 172 MB, a heap of 11.3 GB. It starts, and
eleven checks give Node's answers: reading HTML, `serialize`, events, `getComputedStyle`, `FormData`, cookies,
`localStorage`, XML and fragments (2027-01-01). Once warm, making a page takes 36 ms against 10 ms in Node.

The compatibility page gets the time for it: 90 minutes for the entry and for the workload, a tight heap and
`prefer: "quick-build"` (`npm-compat-catalog.json`). Its speed lanes keep the short budget, three more compiles do not fit
into the job.

The page's own check, `tests/dogfood/jsdom-harness.mjs`, run on a box of 16 GB with 4 cores: "compiled + valid + workload
matched native Node", 35 minutes, 13.0 GB in all. Before the settings for `malloc` the system ended it for its memory.

## Landing review

The selector on `1b21b9d046` missed quoted keys and bracket assignments that main `f66db30f0b` handled. It now
matches writes and reads by property key, including bracket reads across files. A string constant gives the key
within its scope. A write whose key remains unknown can reach any member read. Following a parameter also checks
the members its binding pattern takes.

For eight ways to store the console, two spellings of the read and a renamed import, `joinNodeModules` made the
right choice in 25 of 34 cases on main, 20 on the first revision tested and all 34 after this fix. All 17 calls to
`count` get Node's console and all 17 calls to `log` keep js2's. Joining the 652 JavaScript files under
`jsdom@30.0.1/lib` gave the same 657 files and module resolutions before and after the fix.

The loader test in #8802 must throw on the first read of a missing binding value and record its full name once.
Since #10987 supplies `constants.trace`, the test now reads `options.types`, which the binding explicitly marks
absent. The old assertion failed on main `6fe3b0ba91` and passed on `7528baa9cd`. With this change, all 43 tests
passed on main and all 44 on the branch. Combining their Node library changes also passed all 45 tests in #8802
and #10987, including the check that the trace constants have Node's values.
