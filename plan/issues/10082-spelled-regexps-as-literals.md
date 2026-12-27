---
id: 10082
title: "IR path: new RegExp(\"…\", \"…\") of spelled texts is refused at run time where the literal works"
status: done
created: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
language_feature: regexp
goal: npm-library-support
related: [6677, 9231]
---

# #10082 — `new RegExp("\\p{RGI_Emoji}", "v")` stops the program

## Problem

A RegExp literal is compiled ahead and knows every pattern. `new RegExp("…", "…")` uses the pattern compiler inside the
program, which refuses properties of strings such as `\p{RGI_Emoji}`. A bundler whose target may not know the `v` flag
writes every such literal as a construction, so `string-width` and `wrap-ansi` of the runtimes page stop with "RegExp
pattern outside the run-time compiler" (main 8fb0c814c, 2026-12-27).

## Implementation Plan

- `src/ir/regexp/regexp-literal-admission.ts` holds the one rule for static RegExp constructions. On the Prepared path it
  left `new RegExp("a")` to the constructor. Now a construction by the realm's own `RegExp`
  (`isPristineBuiltinGlobal`) of a pattern and flags the source spells is the literal it stands for: both make a new
  object at each evaluation.
- `regExpPairOf` moves there from `from-ast.ts`, so the rule and the lowering read the same pair. `planRegExpLiteral`,
  whose two answers had one user each, goes; `makesRealmRegExp` takes its place.
- `staticRegExpPairEngineCompiles` refuses a pair that throws a SyntaxError. A literal has passed that check before; the
  engine alone takes a few of them (`x{1}{1,}`).
- An invalid pattern and a `RegExp` that a program replaces stay with the constructor.

Tried first: writing the construction as a literal into the program's text before the analysis. It needed a second
analysis of the program, and missed constructions that start a statement and TypeScript entries.

### Acceptance

1. `string-width` and `wrap-ansi` give Node's answers.
2. The 244 test262 cases whose files hold such a construction keep their verdicts on the IR path.
3. Quality: no new module, no second rule for what a static RegExp is, less code in `from-ast.ts`.

## Left out

A text made at run time (`new RegExp(source)`) with a property of strings still stops the program: its table is large.

Three faster ways of a literal ask for its syntax and do not see a construction: the shared object of `.test` in a file
without any literal, `replace(/a/g, "")`, and the pattern compiler left out for `match(/a/)`. Answers are the same.
