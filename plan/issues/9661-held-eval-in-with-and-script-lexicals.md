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

1. **Held eval in a `with` body** (`eval-value-calls.ts`, `mayCallHeldEval`; new module `with-objects.ts`). A call
   through a holder name is an indirect eval whatever object holds the callee, but a `with` object may give the name
   another binding and its call a receiver. So the call is taken in a `with` body only where the name resolves past
   every `with` around it (`resolvesPastWiths`): each object is a plain one, an object literal or `new Object()` in
   place or in a variable declared before the `with` that nothing else stores into, its prototype stays
   `Object.prototype` (no `setPrototypeOf`, no `__proto__` write), and neither has a member of the name (none of
   `Object.prototype`'s keys; the program gives no object one by a write, a definition, a literal or class member, a
   text it runs, or under a name it does not spell, `sourceMayWriteUnspelledOrdinaryMember`). Then the guard's other
   arm is the plain call of the value it read once (`guarded-eval-call.ts`, `callInWith`), exactly as on the base. The
   name `eval` and `(0, eval)` keep their own rule and abort. Only calls of the program itself are taken: a text's
   `with` may hold an object of the program, which the text's own walk does not see.
   `intrinsic-prototype-writes.ts` gets `sourceMayWriteUnspelledOrdinaryMember`: `sourceMayWriteUnspelledMember`
   without the mention of `Proxy` (a Proxy's members are its handler's; only a copier passes them on). The real
   harness's `createRealm` stand-in names `Proxy` (`Proxy: globalThis.Proxy`), which marks every test.
2. **Eval before a further Script's lexical declaration**. New module `src/ir/eval/further-script-names.ts`:
   - `furtherScriptLexicalNames(file, runsScript)`: the `let`/`const`/class names of the constant texts of the
     file's further Scripts (cached per file and `runsScript`). `lexicalNames` moves here from `further-script.ts`.
   - `declaresOnly(site, name)` (`run-texts.ts`, the module of what eval texts name): the text names `name` only as
     the name of a function declaration or a bare `var`, and runs no eval of its own. The walker
     `namesOnlyInDeclarations` is shared with `onlyDeclares` in `eval-name-places.ts`, which loses its own copy.
   - `eval-name-places.ts` (`placeNames`): such a name of a global text is `hidden`, the place whose stores go through
     the global object (it was only for a catch parameter, B.3.4). That store means the same as one by name wherever
     the further Script's `let` does not stand yet, so it is right whether or not the Script's code stands.
   - `eval-declaration-edits.ts`: the Annex B block function's setter stores a `hidden` name through the receiver,
     as the top-level function already does.
   - `further-script.ts` (`mayStandInProgram`, `constantEvalsBefore`): a direct eval that the script runs once before
     the call, all of whose arguments are constants (so evaluating it runs no code but its text), and whose text at
     most declares the name, is passed over by `namedOnlyAfter` and by the eval-name check.

Acceptance: both files pass; ES5 guard (1,474), ES2015 guard (600) and all ES5 eval-code files lose nothing against
the same runs on a5f6c834d; Prepared bytes of programs without the feature are unchanged. Code quality: no new place
kind, no duplicate walker (the shared one replaces `onlyDeclares`' copy), each change in the module that owns the
concern; `further-script-names.ts` under 60 lines. No correct program of the base may start to abort or change its
result.

## Result

`prepared-census.mts --harness real --jobs 2`, 2026-12-26, the same 2,742 files on a5f6c834d (base) and on this branch
after the review fixes (fresh output files on both trees):

| list | files | base pass | branch pass | lost | won |
| --- | ---: | ---: | ---: | ---: | --- |
| ES5 guard (`lanes/w5/es5-guard.txt`) | 1,474 | 1,473 | 1,474 | 0 | `global-env-rec-with.js` |
| ES2015 guard (`lanes/w5/es2015-guard600.txt`) | 600 | 592 | 592 | 0 | |
| ES5 `eval-code` files | 527 | 525 | 527 | 0 | both targets |
| ES5 files with a held eval, `(0, eval)` or `$262.evalScript` | 269 | 267 | 269 | 0 | both targets |
| other files with those calls | 162 | 151 | 152 | 0 | `language/global-code/script-decl-lex-var-declared-via-eval.js` |

Of all 2,742 files no pass is lost, and no file that fails on both trees fails in another way. The ten that still fail
among the other files are all under `staging/sm/` (eval through a native callback, a second global, `new.target` in
eval). Prepared bytes: `scripts/prepared-byte-identity.mts` (805 programs) is identical on both trees;
`scripts/byte-diff-corpus.mts --corpus prepared` is IDENTICAL (975 identical binaries; 20 files fail
to compile on both trees).

Test: `tests/issue-9661-held-eval-and-script-lexicals.test.ts` (nine programs: four for the two changes, the reviewer's
p1, p2, p4 and the two programs of finding 1).

## Review

Fresh-context review of bbe6faa6d (probes in the lane's `.tmp/rev/`), each finding fixed:

1. **`passesOver` skipped the arguments of the eval** (`further-script.ts`). `eval(typeof x === 'undefined' ? 'var x;' :
   'var x; ')` and `eval('var x;', x = 5)` before `$262.evalScript('let x = 1;')` let the `let` stand and threw a TDZ
   ReferenceError. Now only an eval all of whose arguments are constants is passed over (`constantEvalsBefore`):
   evaluating it runs no code but its text. Both programs end at the Script again, as on the base (tests).
2. **A held call in a `with` body aborted where the base ran it** (p1: a local `e` shadowing the holder; p2: the with
   object's own `e`; p4: `e` stored into in the body). The first fix tried, a second lookup of the name as the other
   arm, reads it twice, which a getter or a Proxy's `has` trap sees, and the check that no lookup runs code failed on
   every test of the real harness (its `Proxy` mention). The fix is the reviewer's first option, a name no `with`
   around can shadow (`with-objects.ts`); then the other arm is the plain call. p1, p3 and p4 now run (p3 aborted on
   the base too); p2's object has a member `e`, so its call is not taken and runs as on the base (tests). The test of
   the first version whose `with` object holds the eval itself (`{ e: e }`) is dropped: that object has a member `e`,
   and the call aborts as on the base.
3. **Generic walkers in `further-script-names.ts`**: `namesOnlyInDeclarations`, `isBareDeclaration`, `declaresOnly`
   moved to `run-texts.ts`, the module of what eval texts may name.
4. **Cache by file ignored `runsScript`**: the cache entry holds the predicate it was made with.
5. **`hidden` overloaded**: kept as one place, with one meaning: a function's global property that another binding
   of its name hides, so that its stores go through the global object. The two hiders (a catch parameter around the
   call, a further Script's `let` that comes to stand) are named in its doc; `eval-declaration-edits.ts` reads only
   that meaning. The multi-line `if` is gone (`isStoredPast`).
6. **Nits**: `passesOver` is one closure per name (`standsFor`), the evals before the Script are found once per
   Script (`constantEvalsBefore`), and the second `eval` test (`spellsIt`) is gone; `declaresOnly` has the one.

