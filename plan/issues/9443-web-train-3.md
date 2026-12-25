---
id: 9443
title: "Land quick builds, smaller programs on compiled libraries and Intl together (train 3)"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: infra
area: ci
language_feature: n/a
goal: maintainability
related: [8873, 9338, 9354, 9366, 9421, 9438]
---

# #9443 — Land quick builds, smaller programs on compiled libraries and Intl together (train 3)

## Problem

PRs 9222 (with 9207), 9229 (with 9157) and 9228 all change how a program gets a library that js2 ships. So does the
second web train (#9438), which they would each conflict with.

## Implementation Plan

- Merge the heads unchanged on top of train 2, one merge commit each: 9222, 9229, 9228.
- One mechanism stays: `demandedLibraries` picks the libraries of a program, and one `compileWith` compiles it with them.
- Acceptance: the changed tests of every contained PR pass, and a sample of test262 gives the same verdicts as main.

## Result

| Merge | What met | How it was resolved |
| --- | --- | --- |
| 9222 | a program that needs a source library beside a compiled one (9207), and the joined web library (#9438) | `demandedLibraries` gives the libraries as text too; `compileWith` alone joins the web parts |
| 9229 | the passes over one function: main's checks of states and numbers in slots, 9229's order | `function-passes.ts` owns every pass that reads one function, `program-middleend-ir.ts` those that read the program |
| 9229 | the console library from a cache, and the compile call that main had changed | `compileOnConsole` wraps the one call |
| 9228 | the list of supplies | `Intl` is one more source supply; the dynamic-code texts are parsed once for both readers |
