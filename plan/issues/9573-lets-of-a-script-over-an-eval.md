---
id: 9573
title: "Prepared path: a further Script's let over a name that an eval declared, and classes for a strict program"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9532]
related: [9193, 9259]
---

# Lexical declarations of a further Script: the last three files

## Problem

Three files of the `script-decl` family still end the program on main 4ecd464732 (2026-12-25):

- `language/global-code/script-decl-lex-var-declared-via-eval.js` and
  `annexB/language/eval-code/direct/script-decl-lex-no-collision.js`: an `eval` declares `f` as a property of the global
  object, then `$262.evalScript("let f = 1;")` binds the name. The eval's text was written as a store into `f`, which
  the `let` among the program's declarations would catch in its TDZ, so the Script was refused.
- `language/global-code/script-decl-lex.js`, only as strict code: a text with a class was taken to mean something else
  in a strict program. #9532 blamed a store into the class's name; that was wrong.

## Implementation Plan

- `strict-eval-text.ts`: a class is strict code in either mode (§11.2.2), so it is never a difference.
- `eval-name-places.ts`: a function whose name a further Script binds is `hidden`, the form that a function under a
  catch parameter has already: its store names the property, `this.f = …`. `eval-declaration-edits.ts` writes a block
  function's store so as well, which lifts the old refusal of one under a catch parameter. One under any other lexical
  binding makes no `var` (B.3.2.3) and is refused, now also under a `let` of the script itself.
- `further-script.ts`: `letsOfScripts` collects those names before the rewrite. An `eval` that runs once before the
  Script and only declares the name does not stand in its way (`makesPropertyOnly`, asked by both sides).
- Quality criterion: no second form of a hidden store, and one test of what a text only declares.

## Result

- The three files pass, sloppy and strict; tests in `tests/issue-9193-further-scripts.test.ts`. 567 test262 files (Annex B `eval-code` and `global-code`, and the
  `script-decl` family), IR path, standalone, against CI's run of main: none lost.
- Merged with main 830afd8b60 (#9430, #9572) on 2026-12-26: 504 files of the same families all pass. An `eval` whose own
  name is the one asked for is no mere declaration, so a function `eval` of a text keeps its meaning (#9572).
- A review with fresh context found that a block function under a `let` became a global property, and that a Script that
  never runs could make an `eval` refuse to compile. It also found an older wrong answer: a block function of an `eval`
  was stored into a top-level `let` of its name. All three are corrected.

Still ends the program: a `let` over a name that an `eval` gave a value or reads in its text, one that code between the
two reads, and an `eval` after the Script that declares the name (a SyntaxError, §19.2.1.3).
