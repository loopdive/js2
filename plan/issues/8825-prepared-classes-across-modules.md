---
id: 8825
title: "Prepared path: classes across the modules of a program"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 7838
depends_on: [8828]
# 2026-12-23: the driver hands the new answers (which class a source evaluates, the TDZ question, dynamic text) to the
# inventory, the select refusals and the startup plan; the answers themselves live in class-binding-reads.ts.
loc-budget-allow:
  - src/ir/prepared-program/program-source.ts
---

# Classes across modules

On the Prepared path a class had a value only in a program of one source. Any class of a program with a second source was
refused ("is in a program of more than one source, where another source may read it (#7842)"), and so was an exported
class ("is exported, and the Prepared path has no class value to export").

## Measured

- npm corpus of 114 packages, main `3151f56d15` with the CommonJS loader of #8815, 2026-12-23: this was the first refusal of
  17 packages (argparse, diff, entities, fuse.js, graphemer, immer, js-yaml, lru-cache, marked, mime, minimatch, pako,
  parse-json, path-to-regexp, semver, yallist, yargs-parser).
- A module that holds only declarations got no module initializer, so its class definition never ran:
  `class A extends 5 {}` alone compiled and did not throw.

## Implementation Plan

- **Home.** A top-level class declaration already has a home (`declarationsReadAsValues`). It gets one in any module of a
  module graph, since its statement and not the module's prologue initializes it, and also where its module exports it.
  An anonymous `export default class` has the `*default*` home; its function name is `default`.
- **TDZ.** `src/ir/classes/class-binding-reads.ts` (new) answers whether a read may run before the class statement: one in
  the class's own source, found by symbol, or one through an import where a reader may run before its imports
  (`ModuleExports.mayRunBeforeItsImports`, or the module imports itself). Only then the home has a TDZ slot, the
  mechanism of a `let` and of `*default*`, so programs that compiled before keep their bytes. This replaces the select
  refusal of an early read for top-level declarations; a nested class's binding has no slot and keeps it.
- **Initializer.** A source whose only startup work is a class definition gets a module-init unit (`classesEvaluatedAlone`): in a
  program of several sources, or where the class is read, exported or its definition runs code.
- **Exports.** An entry's exported class is its home, a global of the dynamic carrier, as an exported function value is
  (#7829). `export default C` too, since nothing writes the binding. A `--wit` program presents no such value and is
  refused by name.
- **Refused by name.** A program with dynamic code (its text may read the class), a class of a Script beside another
  source, a written binding, and a read of `export default C` that may run between the class and that statement (on an
  import cycle, or in a module that imports itself).
- **Realm libraries (#8373).** Every rule about a program's sources asks about the part a class belongs to (`partOf`): a
  library's class is no class of a program with dynamic code or of a Script beside another source.
- **Order.** #8828 evaluates the modules in the order of their requests, so a class's TDZ slot answers every read on a
  cycle, also of a class whose module imports nothing.
- **Class elements (after #8760).** Fields, private names, static fields and blocks, computed keys, generator and async
  methods are the same units in any module. The module's binding ends its TDZ only once the definition is done, static
  elements included (§15.7.15); a read of the class's name inside the class reads its inner binding (§15.7.14 step 27),
  so it asks no TDZ slot (`readsInnerClassName`). An import of the class's own module does.
- **Reuse.** `InitializeBinding` is one helper beside the TDZ check (`throw-reference-error.ts`), and one resolver answer
  (`declarationHome`) gives the home of a class and of an `export default <expression>`.

### Acceptance

- Every export and import form agrees with Node, early reads included; negative cases stay refused by name.
- Programs that compiled before have identical bytes, except those whose class definition was dropped.
- No rule about a class's reads exists twice; the select refusals only ask.

## Result

- Test262, 29 positive files under `language/module-code`, `export` and `import` that name a class: 2 → 8 pass, none lost.
  `instn-named-bndng-dflt-cls.js` gave a wrong answer before.
- About 150 small programs against Node: each agrees, is refused by name, or differs as a program of one source does
  (`Symbol.toStringTag` of an instance, `Function.prototype.toString`, `Object.entries`, texts of messages).
- About 100 further programs with the class elements of #8760 (fields, private names, static fields and blocks, accessors,
  computed keys, generators) in an imported, re-exported, default-exported, extended and cyclic class: each agrees with
  Node, but for texts of messages, or is refused by name. One stops at a named run-time abort (an array in a string
  concatenation), as in a program of one source.
- `class C { [function () {}]() {} }` as a program's only statement runs now: its refusal had no case left.
- Tests: `tests/issue-8825-prepared-classes-across-modules.test.ts`.

## Not here

- A nested class read before its statement, from a hoisted function or a closure (argparse, immer): the binding needs the
  captured TDZ of the open work on `let` and `const` of an outer function.
- `ns.C()` without `new` is refused (no direct-call plan); in Node it is a TypeError.
- `import { C } from "./c.js"; export { C };` is refused as for any import: #8162 makes it an indirect export.
- `export default (class {})` and `export default` of an expression that makes a function have no home (#8093).
