---
id: 10762
title: "Node's module and vm for CommonJS programs that only have to load them"
status: done
completed: 2026-12-31
assignee: ttraenkler/node-thread
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10064, 10245, 10475]
# 2026-12-31: the generated inventory holds two more of Node's modules and the stand-ins for what they load.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Node's module and vm for CommonJS programs that only have to load them

webpack 5.109.2 requires `module` for `builtinModules` and asks for the kind of `stripTypeScriptTypes`. It requires `vm`
at the top of several files and calls `vm.createContext(undefined, { name, codeGeneration })` for each parser, without
running a script in a plain build. js2 has no `module`, and it links `vm` only where it knows every script when it
compiles the program. A `require` of either ends the program.

## Implementation Plan

- `module` and `vm` become shipped modules: Node's own `lib/module.js`, `lib/vm.js` and `lib/internal/vm.js`.
- Node's loader is behind stand-ins in `scripts/node-lib/runtime/lib/`, as `internal/modules/cjs/loader` is now: nothing
  loads another module while a js2 program runs. What js2 lacks throws when it is called.
- The binding `contextify` makes contexts and tells them apart. A script that runs throws.
- `src/node-library/vm-module.ts` still writes the `vm` with a realm for each context where the scripts are known, now
  as a module of its own beside Node's. It decides by file, so that one file with an unknown script changes nothing for
  another one, and each of the two knows the contexts of both. An ES module with an unknown script stays an error of the
  compiler, with its place.
- `linksVm` and its module go, and with them the source that the resolver handed down for it: `vm` is supplied as every
  other module. Bindings and stand-ins get the same parameters.

## Acceptance Criteria

- A CommonJS program that uses `module` and `vm` as webpack does prints the same as in Node.
- Programs whose scripts are known compile to the same as before.
- A file that takes only `createRequire` holds nothing of Node's library, as before.

## Result

- `tests/issue-10762-node-module-and-vm.test.ts` prints the same as in Node: `builtinModules`, `isBuiltin`, `constants`,
  `createContext`, `isContext` and the errors for wrong arguments.
- `module` also has Node's own `SourceMap`, and `findSourceMap` answers as in a Node without `--enable-source-maps`.

## Limits

- `vm.Script`, `runInContext`, `runInThisContext` and `compileFunction` throw for a text that is not known when the program
  is compiled, and so does `createContext(constants.DONT_CONTEXTIFY)` in such a file.
- The first file of a program becomes an ES module, also as CommonJS: with an unknown script it is an error of the compiler.
- A `require("vm")` or `require("module")` for which a file has a fallback succeeds now, as in Node, and brings Node's
  library along (2 MB instead of 9 KB for a small program). The fallback is for a throwing call then.
- `new Module()`, `Module._load`, `_resolveFilename`, `_compile`, `createRequire` for another place, `register`,
  `registerHooks`, `runMain`, `syncBuiltinESMExports`, `setSourceMapsSupport`, `findPackageJSON` and
  `stripTypeScriptTypes` throw when they are called, `Module._cache`, `_extensions`, `_pathCache` and `globalPaths` when they are
  read.
