---
id: 9193
title: "Prepared path: a further Script's functions and lexical declarations, and its SyntaxErrors"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [9026, 9075, 8045, 7739]
---

# #9193 — Declarations of a further Script

## Problem

`$262.evalScript(text)` runs a further Script in the program's realm. PR 9003 writes such a text into its call, but only
one that declares `var`s. Functions, `let`, `const` and classes, and the errors of GlobalDeclarationInstantiation
(§16.1.7) end the program. Its SyntaxError also needed an unchanged global `eval`, which the test262 harness names.
Nine ES2015 files (`language/global-code/script-decl-*.js`) and `annexB/…/script-decl-lex-collision.js` fail for that
(measured on PR 9003's head 577a0e003c, 2026-12-25). Two of them also call `Object.preventExtensions` on the global
object, which aborts: the realm holds that object only in part.

## Implementation Plan

- `src/ir/eval/further-script.ts` decides what a further Script does:
  - a lexical name the program declares, or a constant global: the realm's SyntaxError;
  - a lexical name that is a property that cannot be configured: the same, asked at run time;
  - otherwise the declarations stand among the program's own, where the call is a statement there and no code before it
    names them. Elsewhere the program ends at the call.
- `eval-declaration-edits.ts`: one function each for the global `var`, the global function and the check of every name
  that comes before any binding is made. Functions come before `var`s, as §16.1.7 has it.
- `heldBuiltin` (`eval-rewrite.ts`) holds a built-in at the program's start, so that code of the program that replaces
  it has no part. It replaces `({}).constructor`, which needs the realm's `Object.prototype.constructor`.
- `meansTheSameInCaller` (`inlined-text.ts`) is the one test of whether statements run in the caller as in a script.
- The kernel's `preventExtensions` asks the same as `isExtensible`: whether the realm owns the object. A key the realm
  does not hold still aborts where it is asked for.
- The dead-binding elision reads the text of an `evalScript` call, so a `let` that only such a text repeats stays.
- `strict-eval-text.ts`: strict code may hold a sloppy text's function that cannot tell its mode. test262 repeats these
  files as strict code, where any function ended the program.
- Quality criterion: no second path beside `inlinedText` for `var`s and functions, and no flag beside the held built-ins.

## Result

- All nine files and the Annex B file pass.
- In a strict program such a function lacks the own `caller` of a sloppy one in `Object.getOwnPropertyNames`, which
  ECMAScript allows (§17); a program that names `caller` ends.
- Still ends the program: `annexB/…/direct/script-decl-lex-no-collision.js`, where an earlier `eval` text declares the
  name that the Script's `let` then hides.
