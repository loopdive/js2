---
id: 9042
title: "Prepared path: modules on an import cycle own their bindings"
status: done
assignee: ttraenkler/npm-corpus
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [8093, 8162, 8569, 8616, 8828]
origin: "hono, zod and csv-parse on the Prepared path"
---

# #9042 — bindings of modules on an import cycle

## Problem

A module on an import cycle can run code of a module that has not run yet. §16.2.1.6.4 InitializeEnvironment has made
that module's bindings by then: a `var` is `undefined`, a function exists, a `let`, `const` or class is in its TDZ. On the
Prepared path each module-init filled its own module's homes, too late for such a read. So #8569 gave the modules on or
reached from a cycle no homes for objects, function values, default exports or namespace objects, and #8828 refused by name
each read that might come early. A package whose files import each other did not compile as soon as one of them kept an
object in a variable.

## Implementation Plan

- `program-source-globals.ts`, `instantiatingUnit` (new): the module-init that fills what a source's bindings hold before
  its code runs. It is the source's own, or the first one of the program for a source that
  `mayRunBeforeItsImports`. Three users: the hoisted `undefined` (`legalizeDynamicGlobals`), the function objects
  (`moduleInitFunctionValues`) and the namespace objects (`moduleInitNamespaceObjects`).
- `let`, `const`, class and default-export homes already have a TDZ slot, which answers an early read.
- `module-binding-script-var-home.ts`: every ES module owns its homes. A `var` that is read early
  (`ModuleExports.mayBeReadEarly`) gets the dynamic home, since a typed one cannot hold `undefined`. One that cannot
  have it (annotated with a type, or beside an entry that forwards exports) is refused by name.
- `early-binding-reads.ts` (was `early-module-reads.ts`): the walk over what may run early, without the refusal. Its
  answer is a set of declarations and needs no call plan.
- `import()` tells by the namespace home's slot whether a module has started. The slot now ends its TDZ in the module's
  own init, apart from the object's creation, and has a third state for an evaluation that threw.
- Removed: the early-read refusal of function values and `var`s, `ModuleExports.initializesBeforeItsReaders`, and the early-read
  refusal of `prepared-import-refusals.ts`.

Code quality: one rule for all three kinds of value instead of an ownership condition and two refusals; the module
graph's answers are down to `mayRunBeforeItsImports` and `importsMayReadEarly`.

Acceptance: `tests/issue-9042-import-cycles.test.ts` agrees with Node; the refusal rows of #8093, #8569 and #8828 become
agreement rows; a program without a cycle keeps its bytes.

## Result

All rows agree with Node. An independent review found three faults in the first version, all fixed: the first `import()` of
a cycle always rejected, an annotated `var` read early answered 0, and every number `var` near a cycle lost its typed home.
