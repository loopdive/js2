---
id: 7667
title: "Prepared IR path: a JSDoc annotation in a JavaScript source is not a static contract"
status: done
sprint: current
created: 2026-11-29
updated: 2026-11-29
completed: 2026-11-29
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
depends_on: []
related: [7354]
assignee: ttraenkler/senior-dev
---

# #7667 — JSDoc is documentation, not a contract

## Problem

899 ES5 test262 files include `test262/harness/propertyHelper.js`. Its `verifyProperty` carries JSDoc
(`@param {PropertyDescriptor|undefined} desc`), and a test calls it with a descriptor literal whose member is a
dynamic value: `verifyProperty(o, "x", { value: 1, writable: false, enumerable: v, configurable: true })`. In a
JavaScript file TypeScript's checker reads the tag as the parameter's type, so the literal's member gets the
contextual type `boolean | undefined`, and the Prepared path's implicit-flow rule refuses the program:
"a dynamic value flows into `boolean | undefined`". 250 of 583 probed files stop there. A comment must not decide
whether a JavaScript program compiles, nor what it does.

Slice W2 of #7354 already made the parameter, result and binding contracts read the syntactic annotation only
(`syntacticAnnotation`). That fixed the three places it named; every other place where the checker speaks for the
tag stayed: the contextual type of a literal's member, of an element, of a value returned from a function
expression, a `/** @type {T} */ (x)` cast, `@this`, `@enum`, `@template`, and each `getTypeAtLocation` a lowering
arm asks of a JSDoc-typed name.

## Implementation Plan

**Root cause, not one more arm.** The checker is the one that decides a JSDoc tag is a type. Asking every consumer
to distrust it (one more arm in `landsInCarrier` for a literal's member, then one per neighbour) leaves the rule
spread over the consumers and incomplete by construction. Instead the Prepared standalone lane parses its sources
without JSDoc (`ts.JSDocParsingMode.ParseNone`): the tag never becomes a node, so the checker, the selectors
(`ts.getJSDocType` readers) and `syntacticAnnotation` all see the same thing, an unannotated declaration.

- **Where annotated-ness is decided:** `src/checker/index.ts`, `analyzeMultiSource`, the host's `getSourceFile`
  for a program source. One new `AnalyzeOptions` field says whether JSDoc is parsed. The Prepared entry
  (`src/test262/test262-prepared-entry.ts`, `present`) is the only caller that sets it, on the standalone target:
  the lane on which W2 already declared the tag a comment. The host lane keeps its JSDoc projection (#7106).
- **Reused:** `syntacticAnnotation` stays the IR's predicate and is now true of the checker as well. No new
  predicate, no name list, no harness or path check.
- **Removed:** nothing has to be distrusted any more, so no consumer gains an arm. `src/ir/from-ast.ts` does not
  change.
- **Not touched:** the ordinary pipeline (`analyzeSource`, the language service, `analyzeFiles`) and every
  `ts.getJSDocType` reader: they keep parsing JSDoc.

**Code-quality criterion:** the change is one option and one use of it; no IR module learns about JSDoc; no
consumer of the checker gains a branch. A JavaScript program compiles to the same bytes with and without its JSDoc
comments on this lane (measured).

**Correctness criteria:** the harness shape compiles and answers as node; calls that contradict the JSDoc answer
as node or refuse/abort, never a wrong value; TypeScript annotations keep their contract (P tests green, bytes
identical); JavaScript without JSDoc and the `assert.js` + `sta.js` prelude are byte-identical before and after;
the ordinary pipeline is byte-identical.

## Result

**Where annotated-ness is decided now:** `src/checker/index.ts`, `sourceParseOptions` (used by
`analyzeMultiSource`'s `getSourceFile` for a program source), switched by the one option
`AnalyzeOptions.jsDocIsComment`. `present` in `src/test262/test262-prepared-entry.ts`, the only driver of the
whole-program producer, sets it for the standalone target. `syntacticAnnotation` (`declaration.type`) stays the
IR's predicate; the checker now agrees with it by construction.

**Removed:** two arms of `landsInCarrier` (`src/ir/source-dynamic-contracts.ts`) that existed only because the
checker read a tag: the initializer of a carrier binding and the value returned from a function with a dynamic
result. Without a tag neither has a contextual type (TypeScript gives an unannotated variable's initializer and an
unannotated function declaration's `return` none), so the flow rule never asks. The parameter arm stays: the checker
types an unannotated parameter from its default. `src/ir/from-ast.ts`: 17,058 lines before and after.

**Neighbours of the same class** (base 2164088d78 → head; all are one mechanism now):

| Shape | Before | After |
| --- | --- | --- |
| member of a literal passed for a `@param` object type (the harness case), nested literal, `@typedef` | refused | as node |
| `@type {number}` script var with a string initializer | refused (typed home from the tag) | as node |
| `@type {{a: number}}` var with dynamic members | refused | as node |
| `@enum {number}` object | refused | as node |
| `@type {function(): number}` function expression returning a dynamic value | run-time abort | as node |
| `@type {any}` var | as node, dynamic home | as node, typed home (bytes differ) |
| `@returns`, `@template`, `/** @type {T} */ (x)` cast, `@callback`, `@constructor`, `@const`, `@param` on a local | as node | as node, same bytes |
| checker-inferred types without JSDoc (6 programs) | as node | as node, same bytes |

**Two costs, both the rule applied in the other direction** (a comment must not decide whether a program compiles):

- `/** @param {number} [n] */ function f(n) { return n === undefined ? "u" : n + 1; }` answered as node before and
  is a run-time abort now ("ternary branches have different types (string vs dynamic)"): the tag made the checker
  type `n + 1`. The program without the comment aborted before too; that limit is from-ast's, not this slice's.
- A JSDoc cast to `any` no longer silences a checker error when semantic diagnostics are on. One existing row relied
  on it (`{valueOf…} >>> {…}` in `tests/issue-7354-o2b-to-primitive.test.ts`); it now compiles as the test262
  runner does, with `skipSemanticDiagnostics`. The test262 lane always skips them.

**Measurements** (tsx, fresh node realm per program, at most 10 compiles per process):

- 75 probe programs (11 harness shapes, 30 calls contradicting a tag, 24 neighbours, 6 inferred, 4 TypeScript):
  head 70 right (each with a wrong twin that throws), 2 aborted, 3 refused, wrong 0, invalid 0, exceptions 0.
  Base: 54 right, 2 aborted, 19 refused. 16 refused → right, 1 aborted → right, 1 right → aborted (above).
- The quality criterion: all 72 probe programs that compile on head compile to the same bytes with their JSDoc
  comments blanked.
- Bytes base vs head: the 4 TypeScript programs and the 6 JavaScript programs without JSDoc identical; 30 test262
  files that pass (`assert.js` + `sta.js` prelude, which carry no JSDoc type tag) identical. Ordinary pipeline: 5
  programs (one multi-file with JSDoc) × gc/standalone, 10 of 10 sha256 identical.
- The lever: 60 of the 250 files that stopped at "a dynamic value flows into `boolean | undefined`" (every 4th;
  the es5-map-1129 stubbed-harness probe, compile only): 0 → 60 compile, all valid Wasm. They do not pass yet: 6
  of them run to the run-time abort, because `verifyProperty` and its helpers are abort bodies (`var failures = []`
  escapes untyped; `__getOwnPropertyDescriptor`, a computed `dyn.member_get`, `__extern_is_array`, for-in in a
  function, `JSON`). The same 6 with their last Boolean flipped abort too, so nothing here is a pass.
- test262, real harness, 69 files of `built-ins/Object/create`, `built-ins/Object/defineProperty` and `harness`
  (43 include a JSDoc-typed harness file): base and head identical row by row, 30 pass / 1 fail / 32 compile
  errors / 6 skipped, same bytes. No file newly passes: with the real `propertyHelper.js` every such file still
  stops earlier (`Function` and other names not in scope), so there was no new pass to flip.

**Tests:** `tests/issue-7667-jsdoc-not-a-contract.test.ts` (5 rows, 69 s; the four agreement rows fail on base).
Changed rows: `tests/issue-7354-w2-jsdoc-is-a-comment.test.ts` "refuses by name a `@type {number}` script var
initialized with a string" is now the agreement row "initializes … as node does"; the O2b row above.

**Gates:** the chain passes; with `LOC_GATE_BASE=origin/main` the LOC and function budgets fail in
`src/codegen/statements/*`, `src/codegen/context/types.ts` and `src/codegen/index.ts`, none touched here.
`tests/es5-assignment-expression.test.ts` "keeps existing prepared string storage boundary explicit" fails on
main as well.

## Not done

- The Prepared host lane (`target: "gc"`) still parses JSDoc (#7106's projection reads it).
- The ordinary pipeline's JSDoc readers are untouched.
