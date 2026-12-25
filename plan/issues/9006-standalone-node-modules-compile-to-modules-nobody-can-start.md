---
id: 9006
title: "Standalone: importing node:util, events, crypto or buffer compiles to a module that cannot start"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: bugfix
area: codegen
language_feature: node-builtin-modules
goal: node-compatibility
related: [8802, 8918, 1044, 6979]
origin: "Small programs compared with Node, 2026-12-24"
# 2026-12-25: the `code` field on a compile error, declared, copied and documented once each (4 lines).
loc-budget-allow:
  - src/codegen/context/types.ts
  - src/compiler.ts
  - src/index.ts
---

# #9006 — Standalone: importing node:util, events, crypto or buffer compiles to a module that cannot start

## Problem

```js
import { inspect } from "node:util";
console.log(inspect({ a: 1 }));
```

With `--target standalone`, the default, this compiles without an error or a warning. The module imports `env.inspect`, which no
one provides, so it cannot be instantiated: `LinkError: … function import requires a callable`.

| Import | What the module asks for | `--target wasi` |
| --- | --- | --- |
| `inspect` from `node:util` | `env.inspect` | compile error, right |
| `EventEmitter` from `node:events` | `env.events_EventEmitter_new`, `_on`, `_emit` | compiles, prints nothing, exits with 0 |
| `Buffer` from `node:buffer` | `env.__node_buffer` | compile error, right |
| `createHash` from `node:crypto` | `env.createHash` | compile error, right |

Measured on main `5d460360d`, 2026-12-24. The Prepared path refuses all four. Standalone means that a module needs no host, so an import from `env`
is a compile error the user is not told about.

## Cause

`registerNodeBuiltinImports` (`src/codegen/extern-declarations.ts`) reports the missing module only under `ctx.wasi`. On
standalone it goes on to register the host import. The `EventEmitter` class takes another way that skips the check on `wasi`
too; that one is not traced.

## Implementation Plan

1. Report the error on every target without a JS host, naming the module and the imported names.
2. Find the way `EventEmitter` takes and send it through the same check.
3. Afterwards, no successful standalone compile may contain an `env` import that has no documented provider. Check that in one
   place, on the finished module, as an error. `setTimeout` and the run-time eval provider are documented; list what else is.

Node's own modules are the work of #8802. This issue is only about saying clearly that they are missing.

## Acceptance criteria

1. All four programs are compile errors on `standalone` and `wasi` that name the module.
2. The check on the finished module has a root test.
3. Programs that compile and run today still do, with the same bytes.

## Result (2026-12-25)

- `src/codegen/registry/leaked-host-imports.ts` is the one check on the finished module. It names the Node module behind an import
  and reports `Node's module 'crypto' is not available without a JavaScript host`, with the code `missing-node-module`.
  Other imports without a provider keep the code `host-import-leak`. It also sees `EventEmitter` on `wasi`, whose imports
  were dropped without a word.
- The command line refuses a program that needs a missing Node module: exit code 1, nothing written.
  `--allow-host-imports` writes it anyway. For any other import without a provider (`declare function`, run-time `eval`,
  `setTimeout`) it writes the module and lists what has to be provided, in place of the hint how to run it.
- **Differs from criterion 1:** `compile()` gives an error on `wasi` and with `strictNoHostImports`, and a warning on
  `standalone`. JavaScript embedders provide `env` imports themselves through `buildImports` or the generated
  `.imports.js`, which the tests of #1279, #1492 and #1792 to #1795 do.
- The emitted bytes do not change.
- 109 root test files that import Node modules, use the command line or read the leak report: the same 94 tests fail as on
  the base `ea2e96f2b` (this machine lacks Node 24 and some downloads), all others pass.
