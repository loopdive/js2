---
id: 9089
title: "A computed import() in a package no longer prepares the whole program for it"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: dynamic-import
goal: npm-library-support
related: [8894, 9063]
---

# #9089 — `import(url.href)` in a package

## Problem

An `import()` with a computed specifier may name any module of the program (#8894), so each of them gets a namespace
object, and a module with an export that has no value refuses the program. eslint, expect and stylelint hold such a call:
`import(fileURL.href)` loads the user's configuration file by its URL. None of their programs can run it into a
module of the program, yet none compiles: the typed entry of the npm corpus exports functions with number parameters.

## Implementation Plan

- `src/ir/modules/dynamic-imports.ts`: in an installed package a computed specifier loads the package's modules
  (`packageDirectory`) and those that a literal `import()` of the program names, which have a namespace anyway. In the
  program's own code it loads any module, as before. `ImportSites.unloadable` holds the others.
- `src/ir/modules/import-call-lowering.ts`: naming one of those is the run-time abort `js.value.unsupported`. It is
  not "Cannot find module": the program holds the module, and Node would load it.

A loss we accept: a package that loads another package's module, or the user's, by a computed *relative* path
(`load("../../config.mjs")`) and nothing else in the program imports it with a literal. That worked, and now ends the
program. Loaders of user files pass absolute paths or URLs, which name no module of the program either way.

Quality: one function answers a request for both lists (`where` in `loadModule`); no option.

Acceptance: a program with such a call in a package compiles beside a typed entry; a package still loads its own
modules by a computed name; naming another package's module ends the program instead of rejecting.

## Result

`tests/issue-9089-computed-import-in-a-package.test.ts` covers the three, and that the program's own code and a module
imported elsewhere load as before.
