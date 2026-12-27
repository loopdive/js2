---
id: 9859
title: "List what each npm package of a program can reach, and refuse a build when the list grows"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: compiler
goal: npm-library-support
related: [9067, 9190, 9262]
loc-budget-allow:
  # 2026-12-26: two lines of exports; everything else is in src/reach.
  - src/index.ts
---

# #9859: what each npm package can reach

js2 compiles the source of every package a program uses, so it can say what each of them asks for: network, files,
environment, global variables, prototypes. A list of that, kept with the source, shows what an update brings in.
What the list means and what it leaves out is in [`docs/package-reach.md`](../../docs/package-reach.md).

## Implementation Plan

What is there already: the audit of #9067 follows values through a file and reports each place that changes, runs or hands
out what all code shares. It answers "does this file leave the globals alone", for one file or a whole program.

1. **One package at a time** (`src/reach/`). A whole program is no use as the unit: one `eval` in one package makes every
   other package's answer unknown, and an update of one would change the entries of others. So a package's own files are
   linked, and what comes from anywhere else is a value of which nothing is known.
   - `package-files.ts`: the files that the build takes from each package, as they stand on the disk, from the resolver
     that the build uses.
   - `link-package.ts`: makes one program of them. A CommonJS file goes into a function, on its own lines.
   - `direct-uses.ts`: names of globals and modules, read from the text, code that never runs included.
   - `package-reach.ts`: joins that with what the audit finds by following values.
   - `capabilities.ts`: which kind each global, module and member of `process` is. A name that no table knows is listed.
2. **The audit** (`src/ir/analysis/object-flow/`) gets one more kind of finding, `reach`: a global that code gets by a property
   of the global object, or the whole object where it is copied, given away or read by an unknown key. Only with
   `isHostName`; the checker of #9067 finds what it found.
3. **Growth** (`reach-growth.ts`): a new entry, the first `unknown`, or any change of the code of a package that can reach anything
   already.
4. **Command line** (`src/reach/command-line.ts`): `--reach`, `--accept-reach <file>`, `--check-reach <file>`; the check runs
   before the compile. `packageReach` and `reachGrowth` for JavaScript.

Reused: `wrapperNames` for what a CommonJS file does with `require` and `module`, `resolvesToSourceBinding`, `isTested`,
`engineProperty`. `program-modules.ts` had the marking of handed-out exports inline; it is now `moduleLinks`, used by both ways
to link modules. The names of the global object stood in `built-ins.ts` and move to `audit.ts`.

Acceptance:

- Where js2 cannot tell, the list says `unknown`, and never nothing: `tests/issue-9859-package-reach.test.ts` has the ways out
  that were tried, each with the entry it must give.
- An update of one package leaves the entries of the others alone.
- No byte of a compiled program changes.
- Code quality: no copy of a predicate that exists, one concern per file, no function over the budget.

## Result (2026-12-26, 4-core cloud container, Node 22, three processes at once)

The 134 programs of `scripts/npm-corpus`, 168 packages:

| | with `--guard-keys` | without |
| --- | ---: | ---: |
| Packages without an `unknown` | 127 | 71 |
| of these, reach nothing outside themselves | 80 | 49 |
| Programs listed in under a second | 107 | 79 |
| The slowest program | 37 s | 24 s |

No program made it fail.

## Review

An independent review tried to fool the list and to find duplicated or misplaced code: 15 findings. Fixed, each with a test
where it is about the list: the global object as a prototype, a symbol as its key, `declare const` in TypeScript,
`import x = require()`, a `var` behind a parameter's default, `if (m = module)`, `arguments` of a module, `#imports`,
`import()` of a file of the package, the folders of Yarn and Bun, a file directly in `node_modules`, a broken `package.json` or
accepted list, open-ended entries in the growth rule, and false entries for enums and `export * as`. The audit of #9067 is
back to what it found before. Copies of `importSpecifier` and `packageOf` are gone.

Not changed: a text from outside in `setTimeout` (a stated limit), and an expression of thousands of parts, on which the
resolver of the build gives up first.

## Limits

- The analysis stops at 400,000 calls and then says that the package is too large to follow. With five times as many, the
  slowest package took four times as long and the number of packages without an `unknown` stayed the same.
- An ES module that imports a CommonJS file of its own package, or the other way round, is not followed across that border: what
  crosses it counts as handed out.
- The check takes the list of a new js2 for the packages' own growth where that finds more in the same code.
