---
id: 10836
title: "process.getBuiltinModule answers Node's modules"
status: done
completed: 2027-01-01
assignee: ttraenkler/node-thread
created: 2027-01-01
updated: 2027-01-01
priority: medium
horizon: s
feasibility: easy
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9626, 10762]
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# process.getBuiltinModule answers Node's modules

`process.getBuiltinModule("node:path")` is how a file asks for a module of Node without an import, so that it also loads
elsewhere. TypeScript 7 and webpack's output for `node` do so. In js2 each call threw "js2 does not provide".

## Implementation Plan

- `module-names.ts`: a call of `getBuiltinModule` with a literal name is that module, as `require("path")` is. So the
  outline of a file (`outline.ts`) knows which members the program takes, and the library holds only these.
- `module-files.ts` (`namedBuiltins`): adds them to the library. They need no file of their own, so nothing loads before
  the call.
- `bindings/modules/get-builtin.js`: the method itself, only for programs that name it.
- `bindings/modules/builtin-names.js`: which names Node knows, moved out of the stand-in for `node:module`, which had the
  same rules in `builtinModules` and `isBuiltin`.

## Acceptance Criteria

- The method answers as in Node: the same object as an import, `undefined` for unknown and internal names and for `test`
  without `node:`, and `ERR_INVALID_ARG_TYPE` for what is no string.
- A program that does not name the method holds no more than before.

## Result

`tests/issue-10836-get-builtin-module.test.ts` compares a compiled program with Node.

## Limits

- A computed name finds only modules that the program holds for another reason. Others that Node has throw.
- Where a command has a small module of js2's own for an import (`fs`), the method answers Node's, which is another object.
