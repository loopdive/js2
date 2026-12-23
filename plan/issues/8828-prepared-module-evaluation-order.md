---
id: 8828
title: "Prepared path: modules are evaluated in the order of their requests, not of their names"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: []
related: [8616, 8569, 8093, 8162]
---

# Module evaluation order on the Prepared path

InnerModuleEvaluation (ECMA-262 §16.2.1.6.1.3.1) visits the requested modules in source order, depth first, and
evaluates each after its own requests. The Prepared path sorted the requests by file name:

```js
// entry.mjs
import "./z.mjs"; import "./c.mjs"; // Node runs z, c; the Prepared path ran c, z
```

It compiled without a word and answered wrongly. An import cycle was ordered by name as a whole (#8616).

## Measured

Base `3151f56d15`, 2026-12-23, programs of 3 to 8 modules that note their names, against Node 25: side-effect imports, a
diamond, re-exports, a namespace import, a deep graph, the cycle of #8616, two cycles with a shared module, a module
reached from a cycle and an entry on a cycle all differed, 10 of 10.

- The order comes from `orderSourceKeys` in `src/ir/identity.ts`, whose edges `sourceDependencies` sorts by name.
- `inventory.sources`, the startup plans, the ABI order and the source ids share that one order. The validation, the
  codec and the presentation each check that they agree.
- The ordinary pipeline builds its identities with the same function. It runs the modules in the order of
  `analyzeMultiSource`, which already follows the requests, so only its ids are by name.
- No compiler driver on main hands over `resolvedDependencies`; only literal `eval` and `Function` texts have an entry.

## Implementation Plan

- **Order.** `src/ir/modules/module-evaluation-order.ts`, new: a depth-first walk from the entry. A request of a module that
  is still waiting does not wait for it, which is the specification's order for cycles as well. Sources no request
  reaches follow in their canonical order; beside a Script entry, which requests nothing, nothing changes.
- **Where it applies.** A new inventory option `requestsModule`, which the Prepared producer gives. The inventory itself is
  in evaluation order there, so the checks above stay as they are, and a separate startup order is not needed. The
  ordinary pipeline does not set it and keeps its ids. `sourceDependencies` returns the requests in source order and the
  canonical order sorts them where it needs to.
- **Requests.** `src/ir/modules/module-requests.ts`, new, is the one answer, for the order and for the import graph of
  `ModuleExports`. In a JavaScript file every `import` and `export … from` requests its module. In a TypeScript file the
  statements tsc emits by default do: a binding no code uses as a value is dropped, and a statement that loses its last
  binding with it (`import { B }` for a type, `import { type B }`, a default interface, a namespace used in types,
  `typeof q` in a type, `export { type T } from`). The emit resolver's `isReferencedAliasDeclaration` answers the same, but
  is internal and needs a full check of the file; the walk reuses `isValueReference` and `identifierValueSymbol`.
- **Early reads.** On a cycle the right order lets a module call functions of modules that have not run. A `let`, `const` or
  default export answers by its TDZ slot. A `var` or a function's value has none, and a read would give 0 or an
  empty reference where the specification gives `undefined` or the function. `src/ir/modules/early-module-reads.ts`, new,
  refuses those: the references of what ran before are followed through function declarations, so a `var` that is
  read only later stays accepted. It asks the homes (`globalByDeclaration`) and `ModuleExports`, and shares
  `refuse` with `prepared-import-refusals.ts`.
- **Not here.** Homes filled at link time, which would answer instead of refusing: #8616 stays open for that.

### Acceptance

- Correctness: the order equals Node's for every graph above; an early `let` or `const` read is a ReferenceError; an early `var`
  read is refused by name; one-source programs and the ordinary pipeline keep identical bytes.
- Quality: one walk, one option, no second order beside the inventory's; a handful of lines in `identity.ts`.

## Result

- 10 of 10 programs agree with Node. `tests/issue-8828-module-evaluation-order.test.ts`.
- Early reads through a cycle: more than 100 small programs (a binding of each kind in a module reached from the cycle and in
  one on it, reads through functions, re-exports, namespaces, patterns). On the branch each gives Node's answer, is
  refused by name, or stops at a body the path could not lower before either. On the base, 11 of 19 gave a value
  where Node throws a ReferenceError.
- A direct call (one in the call planner's `directCalls`) runs a function's body and does not read its value, so
  `export function d(x) {…} d.version = 5;` stays callable early. The calls that do read it stay refused: a reassigned
  function, a spread argument, `d?.()`, `d.call()`, a body that uses `this` or its arguments object, a generator.
- test262, the 218 synchronous positive files of `language/module-code`, `language/import` and `language/export` with more
  than one module, a stand-in runner (harness prepended, fixtures as modules), base and branch: 16 pass on both, no
  file changes its verdict.
- Bytes: seven one-source programs on both pipelines, and three programs of several modules on the ordinary pipeline
  (standalone and gc), are identical. A Prepared program whose names are already in evaluation order is too.
- Refused although nothing runs early. The analysis does not run the program: it counts every `var` that early code
  names, or a function it names (in any number of steps) names. On a cycle, or in a module reached from one, these
  compiled before and are refused now, where `g` is a function that reads a `var` of a module that runs later:
  - `reg(() => g(1))` or `reg(g)` where `reg` does not call its argument, and `export default () => g(1)`;
  - `if (flag) g(1)` where `flag` is false;
  - a call of `g` that takes the branch without the `var`.

  A `let` or `const` is not refused there: its TDZ slot answers at run time. Doing the same for a `var` is not small. On
  a cycle its home is typed (an f64 has no `undefined`), and `undefined` is an object of the realm that only code can
  store (#8830), so each such home would need the dynamic carrier and a store before the first module runs. #8616.
- TypeScript's erased imports: 262 files compared statement by statement with what tsc emits, no difference. A module that
  is named for types alone and requested by none is still part of the program and runs after the entry, where tsc's
  output would not load it. It ran on the base too.
- The walk recurses, so 5,000 modules in one chain overflow the stack, as the name order does.
- A source that no request reaches now runs after a module entry, not at its place by name. The fixture of
  `issue-3525-prepared-source-map-data.test.ts` has one, so its catalog order is updated.
- The 114 packages of the npm lane's corpus: no case changes its verdict; one refusal names another class.
