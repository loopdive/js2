---
id: 8367
title: "Speculative lexer ahead of the parser on a second thread: measured, no-go for now"
status: blocked
sprint: current
created: 2026-12-21
updated: 2026-12-21
priority: low
horizon: l
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
parent: 8366
related: [7682, 8351, 674, 1626]
blocked_by: "no standard thread start for WasmGC modules; start-up cost exceeds the gain"
assignee: "ttraenkler/claude-ir-dependence"
---

# #8367 — speculative lexer ahead of the parser

Child of [#8366](./8366-dependence-analysis-for-prepared-runtime-calls.md) (dependence analysis on the Prepared path).

**Decision: no-go.** The idea is correct and its predictions almost always hold, but a second thread costs more to start
than it saves, no current standard starts one for a standalone module, and the proof needs analyses the compiler lacks.

## Problem

Acorn's lexer and parser run in turn on one thread. The proposal: the compiler proves that a method M (`nextToken` and
everything it calls) depends only on immutable input and a small state S of `this` fields and writes only a small set
S'. A second instance of the same module then runs M ahead and publishes records (S, S', result). The main thread
applies a record only if its own S equals the recorded one, and otherwise runs M normally. Acorn's source stays
unchanged, which also rules out `Parser.extend` plugins and patched copies.

## Measurement

Pinned Acorn 8.16.0, Node 24.24.0 (V8 13.6), Apple M5 Max (18 cores), 2026-12-21, branch base `48387b697f`. The machine was
shared; the load is given per row. Under load the minimum is the best estimate of a quiet machine, and two-thread
medians are pessimistic because both threads compete for cores. Scripts were throwaway files in `.tmp/` (not
committed); each subsection says what they did. Commands, with `A=tests/dogfood/.acorn/package/dist/acorn.mjs`:

| Section | Command |
| --- | --- |
| 1 | `node .tmp/state-static.mjs $A nextToken`; `node .tmp/state-dynamic.mjs run`; `DROP=<field> node .tmp/spec-fuzz.mjs 40000` |
| 2 | `node .tmp/state-compare.mjs <files>`; `node .tmp/state-writers.mjs <files>` |
| 3 | `ARMS=twoThreads,recordsReady node .tmp/spec-pipe.mjs <self or characters> <runs> <warm-ups>`; `node .tmp/spec-cold.mjs 14` |
| 4 | `node .tmp/wasm-start.mjs`; `node .tmp/wasm-lexprof.mjs`; `node .tmp/wasm-second.mjs` |
| 5 | `node .tmp/spec-ring.mjs self 60` |

The 12 npm files are from the installed `lodash`, `moment`, `react`, `react-dom` (two), `marked`, `three` (two), `redux`,
`esbuild` and `prettier` (two).

### 1. S and S'

`.tmp/state-static.mjs` walks the TypeScript AST of the unchanged file from `nextToken` over its call graph and solves
"read before written", "may write" and "must write" to a fixed point (154 functions; 434 method call sites, 58 function
calls, one `updateContext` dispatch with 10 targets, one `override` dispatch with one target, 128 built-in calls).
`.tmp/state-dynamic.mjs` runs the parser behind a Proxy receiver on the self-parse, the 20 corpus files and three
special inputs (43,424 `nextToken` calls, `locations` off and on; one special input ends in a syntax error). Every field seen at run time is in the static set.

| | Fields |
| --- | --- |
| Immutable after construction | `input`, `options`, `keywords`, `inModule`, `sourceFile` |
| **S** (read before written) | `pos`, `type` (the previous token), `context` (array and elements), `exprAllowed`, `strict`, `lastTokEnd`, `inTemplateElement`, `regexpState`; with `locations` also `curLine`, `lineStart` |
| **S'** always written | `start`, `end`, `type`, `value` |
| **S'** sometimes written | `pos`, `exprAllowed`, `context` elements, `containsEsc`, `inTemplateElement`, `regexpState` and 19 of its fields; with `locations` also `startLoc`, `endLoc`, `curLine`, `lineStart` |

What this means for a key:

- **`context`**: only the top two elements and "is the depth 1" are needed, plus a walk of the stack for the word
  `yield`. The change is a push, one or two pops, or a replaced top. The elements are 10 shared, never mutated objects.
- **`lastTokEnd`** is redundant: it equals `pos` on entry, except for the first token after a `#!` line.
- **`strict`** is read only for numbers with a leading 0 and octal, `\8` and `\9` escapes (4 reads in 43,424 calls). `exprAllowed`
  was read before being written 103 times.
- **`regexpState`** is scratch memory that is reset before use. **`inTemplateElement`** is false after every normal return.
- **`containsEsc`** is written only by words, so a record must be able to say "not written".
- **Syntax errors**: M throws, no record is published, and the main thread runs M itself and raises the error.
- **Callbacks**: `options.onComment` is called inside `nextToken`, `options.onToken` in the caller `next`. Either makes M
  impure, so a run with one of them cannot speculate.

Is this key sufficient? `.tmp/spec-fuzz.mjs` compared plain parsing with record-applying parsing on 40,000 mutated inputs,
including the error text and position: **0 differ**, with 148,038 key misses exercised. Controls that ignore one field
fail as they should: `type` 5,429 differ, `exprAllowed` 12,142, top of `context` 8,965, second element 9,082, `strict`
1,931, `lastTokEnd` 0 (redundant). A first version of the fuzz without targeted inputs did not detect four of these
omissions, so its "0 differ" counted for nothing.

### 2. Who changes S between two calls

| Writer (line in `acorn.mjs`) | Effect | Self-parse and corpus (43,394 tokens) | 12 npm files (778,931 tokens) |
| --- | --- | --- | --- |
| `next` (5424) | `lastTokEnd` and siblings from the current token | every token, predictable | every token |
| `parseIdentNode` (3691) | `type` from keyword to `name` (`scope.var`) | 5 | 690 |
| `parseIdentNode` (3689) | pops `context` for a property named `class` or `function` | 0 | 1 |
| `overrideContext` (3020, 3069) | replaces the top of `context` (`a ? b : {}`) | 0 of 75 calls | 34 of 3,079 calls |
| `parseMaybeAssign` (2695) | `exprAllowed = false` for a plain `yield` | 0 | 0 |
| `parseExprAtom` (2990) | re-reads a division as a regular expression, moves `pos` | 0 | 0 |
| `parseFunctionBody` (3568), `parseBlock` (1365), `parseClass` (1512, 1533) | `strict` | 6 | not counted for all files |

No lookahead saves and restores `pos`: the lookahead helpers search `input` with a regular expression from `pos`.

`.tmp/state-compare.mjs` compared S at every entry with a lexer that runs without the parser:

| Key | 12 npm files: tokens whose key fails |
| --- | --- |
| fields M really read for this token | 1,219 of 778,931 (0.16 %), 102 with a different result |
| the static S including `strict` | 30,475 (3.9 %), of which 29,261 of the 29,324 tokens of `moment.js` |

`moment.js` has `'use strict'` inside a function, which only the parser notices. A record must therefore carry the fields that were
read for that token, not the static S. The lexer never lost its position on real code, so no restart was needed.

**The 5 mismatches** of the earlier measurement are not lexer errors. They are `this.var`, `scope.var`, `scope$2.var`,
`scope$3.var` and `this.scopeStack[0].var`. `parseIdentNode` overwrites `type` with `name` before `next` hands the token
to `onToken`, which is where that measurement looked. The following token then sees another previous type: 5 key misses,
0 different results.

### 3. End to end

`.tmp/spec-pipe.mjs`: a warm worker runs Acorn's unchanged lexer and writes 32 bytes per token in blocks of 256 to a
`SharedArrayBuffer`. The main thread checks the key, applies the record and re-creates the values. The source is copied
to the worker as UTF-16. AST equality was checked on 28 files (`.tmp/spec-check.mjs`). The rules for re-creating values
were **written by hand for Acorn**, so these numbers are better than a derived version could reach.

| Self-parse, 230,947 characters, 41,891 tokens | Minimum ms | Plain / this |
| --- | --- | --- |
| plain parse | 5.80 to 6.32 (eight runs, load 24 to 93, one of them on 229,808 characters) | 1.00 |
| lexer alone | 3.00 | 1.93 |
| lexer writing records | 3.65 | 1.59 |
| parser with all records ready (infinitely fast lexer) | 3.92 to 4.00 | **1.47 to 1.61** |
| two threads, worker already running | 3.98 to 4.43 (three runs) | **1.36 to 1.50**; paired median 1.34 to 1.42 |

The 1.92x bound measured in #8366 falls to about 1.5x because checking and applying the records costs about 1.2 ms (28 ns per
token). Re-creating strings and `RegExp` objects is 0.35 ms of that (8 ns per token).

Size sweep with a worker already running, load 93 to 106:

| Characters | Plain ms | Two threads ms | Ratio by minimum | by 10th percentile |
| --- | --- | --- | --- | --- |
| 1,189 | 0.032 | 0.051 | 0.64 | 0.58 |
| 4,644 | 0.106 | 0.104 | 1.02 | 0.91 |
| 9,527 | 0.223 | 0.192 | 1.16 | 1.07 |
| 19,317 | 0.436 | 0.348 | 1.25 | 1.19 |
| 59,946 | 1.450 | 1.066 | 1.36 | 1.34 |
| 461,301 | 12.02 | 8.20 | 1.46 | 1.38 |
| 922,603 | 24.18 | 17.96 | 1.35 | 1.36 |

With the thread started for the parse (`.tmp/spec-cold.mjs`, a fresh process per sample, 14 pairs, load 96):

| Input | Plain, minimum / median ms | With thread start | Thread ready after |
| --- | --- | --- | --- |
| self-parse | 28.8 / 37.7 | **57.8 / 72.2** | 29.5 / 36.7 |
| 4,644 characters | 5.3 / 6.2 | **34.6 / 46.3** | 28.1 / 36.7 |

### 4. The compiled module

Artifact: Prepared standalone Acorn built from main `3a2742efed` by the #8366 work (sha256 `a1b6ef76…`, 2,979,415 bytes, no
imports), load 51 to 130.

| Fact | Value |
| --- | --- |
| warm self-parse, thread CPU | minimum 40.7 ms, median 43.8 ms |
| `nextToken` with callees, share of `parseSelf` (CPU profile, 60 parses) | 39.7 of 93.5 points = 42 %, so at most **1.74x** at zero hand-off cost |
| new worker with a second instance and `__module_init`, code already compiled | **32.5 ms** minimum, 35.0 median; 12.4 of it instance and init, 19.6 an empty worker |
| input copy, shared memory to GC array / back, 230,947 units | 0.16 / 0.12 ms |

`nextToken` was identified by profiling the module's `tokensWithLocations` export, where the chain `getToken`, `next`,
`nextToken` is visible.

### 5. One thread, lexer in batches

`.tmp/spec-ring.mjs`: the lexer fills a reused ring of N slots that keep references, the parser drains it. Thread CPU, minimum,
self-parse, load 77: N = 1: 0.79x, 16: 0.75x, 256: 0.78x, 4,096: 0.77x of plain speed. **Batching runs at 75 to 79 % of plain speed**, and the
batch size makes no difference, so there is no locality gain to collect.

## Decision

**No-go**, for four independent reasons.

1. **Start-up exceeds the gain.** The best possible saving on today's compiled self-parse is 18.6 ms (42 % of 43.8 ms), and
   the second instance costs 32.5 ms. Break-even, by arithmetic and with free hand-off, is about 0.4 million
   characters. At the 9 ms that #8351 reports for the tuned module, with the same lexer share assumed, it moves to about 2 million. In V8 (2.1 ms saved, 28 ms start) it is about 3 million.
   The faster the compiled module gets, the less this pays.
2. **Even an already running thread gains little**: 1.36 to 1.50x on 231 KB, nothing at 5 KB, for about 1.3 times the
   total CPU time. It pays from about 10,000 characters.
3. **Nothing standard starts the thread** (see Execution model).
4. **The proof is far away** (see Missing compiler facts), and its largest part has no other consumer yet.

Rejected alternatives: batching on one thread (slower, see 5) and hand-written stage splitting (needs changed source).

**Reopen when all three hold:** a standard way to start a thread that shares a module with GC types; a measured second-instance start below
2 ms; and a workload that parses many files or more than about 1 MB per process with a long-lived worker.

### Execution model

- Standalone has no host, so nothing can start a second instance.
- `--target wasi` uses Preview 1, whose matching extension is [wasi-threads](https://github.com/WebAssembly/wasi-threads):
  `thread-spawn` instantiates the module again and shares only imported linear memory. Its README calls it a legacy proposal
  that shared-everything-threads will replace. Wasmtime lists that successor as
  [unimplemented](https://docs.wasmtime.dev/stability-wasm-proposals.html) (read 2026-12-21).
- In wasi-threads **a trap in any thread ends all threads**. A speculative run on a wrong S must then be proven free of traps and
  endless loops, not only free of visible writes.
- A Worker started by the embedder works in browsers and Node, but it is a host dependency, against the standalone-only
  direction.
- The repository has none of this. `src/emit/binary.ts` writes memory limits only as `0x00` or `0x01` (no shared flag),
  `src/emit/opcodes.ts` has no atomic instruction, `src/codegen/atomics/atomics-native.ts` implements `Atomics` for a
  single agent, and #674 and #1626 are open backlog items.

### Missing compiler facts

Compared with `src/ir/analysis/effects.ts` on main and `prepared-call-effects.ts` / `prepared-field-regions.ts` on
`origin/codex/8351-structured-inline`. The comparison was made by reading them; they were not run on Acorn.

| Needed | Today | Gap |
| --- | --- | --- |
| Fields read and written, by name | `effectsOf`: "reads heap", "writes heap". `preparedCallEffects`: which parameter is written, no reads, no names | a summary per (object, field) with reads, may-writes and must-writes |
| Effects of property runtime calls | #8366 counts 39,465 calls and 0 typed field reads in Acorn. A runtime call falls into the default case and makes the whole function "unknown" | an effect class with a field name for literal-key reads and writes |
| Interprocedural solution | `preparedFieldRegions` knows names, but restarts at every block and only under run-time checks | "read before written" over loops, branches, throws and 154 functions |
| Method targets | `directTargets` resolves only unit bindings. `prototype-method-targets.ts` gives candidates that a run-time identity check must confirm | a sealed method table, including `updateContext` and `override` stored in objects |
| Array contents | none | a push/pop effect relative to the array's end |
| Objects as part of S and S' | none | proof that `TokenType` and `TokContext` objects come from a deterministic module init, never change afterwards, and can be named by index in both instances |
| Token values | none | a copyable form per value, or proof that it is a slice of the input. The harness had this written by hand |
| Scratch state | none | proof that `regexpState` is dead outside M |
| Predicting S | none | choose `next`, not `nextToken`, as M, so that the lexer iterates on its own output; its S adds `start`, `end`, `containsEsc` and the argument |
| Safe failure | none | bounded work, no trap, cancellation |

**Closed world required:** no code outside the module reaches `Parser.prototype`, the token type and context tables or their
objects after module init; no subclass or `Parser.extend` plugin overrides a method in the call graph; `options.onComment` and `options.onToken`
are absent; the used `String`, `Array` and `RegExp` prototype methods are unmodified. The callbacks and the receiver's
class can be checked once per parser at run time. The rest must be proven or guarded by a version check.

## Implementation Plan

Not to be started before the reopening conditions hold. No product code was written: no step is both useful alone and
has a consumer today.

| Step | Module | Concern |
| --- | --- | --- |
| 0 | none | repeat the size sweep with the then-current compiled module and thread start; stop if the self-parse does not win with start-up included |
| 1 | `src/ir/analysis/runtime-call-effects.ts` (#8366) | add the literal field name to property reads and writes |
| 2 | `src/ir/analysis/field-state-summary.ts` | reads-before-writes, may-writes and must-writes per function; extends the worklist of `prepared-call-effects.ts` instead of a second one |
| 3 | `src/ir/analysis/frozen-module-objects.ts` | objects that module init creates once and nothing changes, with a stable index |
| 4 | `src/ir/analysis/speculative-method.ts` | selects M, S and S', or refuses with a reason |
| 5 | `src/emit/binary.ts`, `src/emit/opcodes.ts` | shared memory flag and atomic load, store, wait and notify (shared with #674) |
| 6 | `src/ir/passes/speculative-method.ts` | guarded call: record check, apply, otherwise the original call |

Steps 1 and 2 are worth building earlier only if #8366 or #7682 has a single-threaded consumer for them.

Acceptance:

- Correctness: identical AST and identical raised error with speculation on and off for 23/23 Acorn cases and for a mutation
  test. The test must fail when any single needed key field is ignored.
- Performance: the self-parse wins with thread start included, in a forward and a reverse paired group, and a 5 KB file is not
  slower. Otherwise the pass stays off.
- Code quality: one concern per module, one worklist solver shared with `prepared-call-effects.ts`, no Acorn name in `src/`,
  no budget grant.

## Not verified

- No measurement on a quiet machine, and none on a Wasm runtime without JavaScript (no `wasmtime` on this machine).
- The cost of checking and applying a record inside the compiled module. The 1.74x is a bound without it.
- A policy in which the main thread lexes on its own instead of waiting for a late record.
- The key check with `locations: true` was covered by the field analysis only, not by the end-to-end harness.
