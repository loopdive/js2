---
id: 9661
title: "Prepared path: a held eval in a with body, and an eval that declares a name before a further Script's let"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9563]
related: [9259, 9221]
---

# A held eval in a `with` body; an eval before a further Script's `let`

## Problem

Two ES5 files fail on the Prepared path of PR 9466 (head a5f6c834d) with the abort `__realm_builtin_caller` ("call
through a value of a built-in the realm cannot call"): the realm's `eval` reached as a value, whose text has no source.

1. `language/eval-code/indirect/global-env-rec-with.js`: `var _eval = eval; … with (o) { _eval("…") }`.
   `mayCallHeldEval` takes a call through a name that holds `eval` (`namesHoldingEval`), but not in a `with` body:
   there only the name `eval` itself was taken, since the object of the `with` may hold the callee.
2. `annexB/language/eval-code/direct/script-decl-lex-no-collision.js`: `eval('if (true) { function test262Fn() {} }');
   $262.evalScript('let test262Fn = 1;')`. The further Script's `let` stands among the program's own statements
   (`further-script.ts`, `lexicalScript`), but only where no eval text names it (`mayStandInProgram`). Here the eval
   does, and its rewrite stores the function by name (`test262Fn = value`), which with the `let` in the program would
   meet the binding in its TDZ instead of the global object's property (§9.1.1.4.1, §19.2.1.3).

## Implementation Plan

Measured 2026-12-26 on 9466 head a5f6c834d (`prepared-census.mts --harness real`): of the ES5 scope
(`/home/user/wt-es5n/.tmp/es5/scope2.txt`), 269 files call an eval held by a name, `(0, eval)` or `$262.evalScript`;
these two are the only ones that fail. Beyond ES5, 162 more such files; their base is in the Result.

1. **Held eval in a `with` body** (`eval-value-calls.ts`, `mayCallHeldEval`). A call through a holder name is an
   indirect eval whatever object of the `with` holds the callee, so it is taken like one outside a `with`. The receiver
   that such an object gives a function of another name is already handled: `guardedEvalCall` ends the program in the
   other arm for every call in a `with` body. Only the name `eval` keeps its own rule (a `with` object may make it a
   direct eval of another binding). No new code path: the identifier branch splits into the `eval` rule and the holder
   rule.
2. **Eval before a further Script's lexical declaration**. New module `src/ir/eval/further-script-names.ts`:
   - `furtherScriptLexicalNames(file, runsScript)`: the `let`/`const`/class names of the constant texts of the
     file's further Scripts (cached per file). `lexicalNames` moves here from `further-script.ts`.
   - `declaresOnly(text, name)`: the text names `name` only as the name of a function declaration or a bare `var`,
     and runs no eval of its own. The walker `namesOnlyInDeclarations` is shared with `onlyDeclares` in
     `eval-name-places.ts`, which loses its own copy and `isBareDeclaration`.
   - `eval-name-places.ts` (`placeNames`): such a name of a global text is `hidden`, the place whose stores go through
     the global object (it was only for a catch parameter, B.3.4). That store means the same as one by name wherever
     the further Script's `let` does not stand yet, so it is right whether or not the Script's code stands.
   - `eval-declaration-edits.ts`: the Annex B block function's setter stores a `hidden` name through the receiver,
     as the top-level function already does.
   - `further-script.ts` (`mayStandInProgram`): a direct eval that the script runs once before the call, whose texts
     at most declare the name, is passed over by `namedOnlyAfter` and by the eval-name check.

Acceptance: both files pass; ES5 guard (1,474), ES2015 guard (600) and all ES5 eval-code files lose nothing against
the same runs on a5f6c834d; Prepared bytes of programs without the feature are unchanged. Code quality: no new place
kind, no duplicate walker (the shared one replaces `onlyDeclares`' copy), each change in the module that owns the
concern; `further-script-names.ts` under 60 lines.

## Result

`prepared-census.mts --harness real --jobs 2`, 2026-12-26, same 2,742 files on a5f6c834d (base) and on this branch:

| list | files | base pass | branch pass | lost | won |
| --- | ---: | ---: | ---: | ---: | --- |
| ES5 guard (`lanes/w5/es5-guard.txt`) | 1,474 | 1,473 | 1,474 | 0 | `global-env-rec-with.js` |
| ES2015 guard (`lanes/w5/es2015-guard600.txt`) | 600 | 592 | 592 | 0 | |
| ES5 `eval-code` files | 527 | 525 | 527 | 0 | both targets |
| ES5 files with a held eval, `(0, eval)` or `$262.evalScript` | 269 | 267 | 269 | 0 | both targets |
| other files with those calls | 162 | 151 | 152 | 0 | `language/global-code/script-decl-lex-var-declared-via-eval.js` |

The ten that still fail among the other files are all under `staging/sm/` (eval through a native callback, a second
global, `new.target` in eval). Prepared bytes: `scripts/prepared-byte-identity.mts` (805 programs) is identical on
both trees; `scripts/byte-diff-corpus.mts --corpus prepared` in the PR body.

Test: `tests/issue-9661-held-eval-and-script-lexicals.test.ts` (four programs; all four fail on the base).
