---
id: 9942
title: "A large program is not compiled first only to learn that it prints objects"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [7172, 9174, 9220, 9931]
assignee: "ttraenkler/claude-large-bundles"
---

# #9942 — A large program is not compiled first only to learn that it prints objects

## Problem

Measured on 2026-12-27 on `52480f737`, a bundle of 1 MB that exports one function, 510 s with a profiler:

- About 72 s went into a compile that was thrown away. A program that may print objects is compiled without the console
  library first (#7172). If a value of unknown type reaches the console, that compile ends and the program is compiled
  again with the library. In a program of this size some value always does.
- About 10 s went into `bindingIsReassigned` of the CommonJS rewrite. It walks over the whole file for each `var` and
  `let` at the top level, 3,029 of them, before anybody has asked whether one is a `require`.

## Implementation Plan

- `ConsoleAborts` (`src/compiler/console-library.ts`) says whether the first compile is worth a try: not for a program of
  250,000 characters or more whose first compile could not be kept at an abort (it exports something, starts later or
  prints objects for sure). `presentWithTexts` asks it. If the compile with the library is refused, the one without it
  follows as before. Programs with Node's library already skip the first compile for the same reason.
- `tryRewriteStatement` (`src/cjs-rewrite.ts`) had one loop for `const` and one for `var` and `let`. One is left. It asks
  whether the binding is written to only once the declarator is known to be a `require`.

Price: a large program whose unknown values are never objects gets the library for nothing (about 0.5 MB before
wasm-opt). A program whose text cannot print an object still does without it.

Acceptance: `tests/issue-9942-large-programs-compile-once.test.ts`; same bytes for the proving programs and Acorn.

## Result

Measured on 2026-12-27, the 1 MB bundle with its driver, Node 24, one run each: main `831b99785` 846 s and 9.0 GB, this
change with #9931 697 s and 8.1 GB. On the bundle cut to 618 KB #9931 alone brings 10 of 217 s, so most of the
difference comes from here. The binary is the same (20.8 MB). The 805 proving programs and Acorn give the same bytes.
