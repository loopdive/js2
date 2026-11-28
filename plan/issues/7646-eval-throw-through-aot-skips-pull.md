---
id: 7646
title: "Provider realm ↔ shared mirror sync on callback return and throw"
status: ready
sprint: Backlog
created: 2026-11-28
updated: 2026-11-28
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
goal: runtime-eval
related: [7644, 7645, 7647]
---

# #7646 — provider realm ↔ shared mirror sync on callback return and throw

## Problem

Found in the review of the [#7644](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7644-eval-push-pull-one-namespace-for-all-modules) plan (PRV-7644, finding 3) and in its release review.

The QuickJS provider evaluates in its own realm, which keeps its own copy of the eval-visible globals. The shared
global object is synchronised with that copy only at fixed points (`scripts/quickjs-eval-provider.mjs`):

- an eval entry copies shared → realm when it starts (~L3139, ~L3222) and realm → shared when it ends, on both the
  normal and the provider-side throw path;
- an apply of an eval-made function copies both ways only at evaluation depth 0 (`qjsEvalDepth === 0`, ~L4362).

Around these points, the caller pushes its bindings onto the shared object before each provider entry and pulls them
back after (`emitRuntimeEvalResultUnwrap`, `src/codegen/expressions/runtime-eval-provider.ts`). Two transitions
leave the realm and the shared object out of step.

### Trigger 1: a throw through AOT code inside an eval

When the eval'd source calls an AOT function that throws, the Wasm exception, carrying the caller's tag, unwinds
straight through QuickJS's frames:

- The provider never writes the realm back, so every write the eval made before the throw is lost.
- `qjsEvalDepth` is never decremented, so every later apply of an eval-made function skips its realm sync.
- The caller's unwrap never runs either, so its pull and the provider-active reset are skipped too.

#7644 first wrapped the provider call to pull and restore the tag on this path. The wrap fired, but it could not
recover the write, because the write was still in the realm. It changed no measurable row, so it was removed (see
#7644's Results). A fix here has two parts:

- the provider writes back, and resets its depth, on this path;
- the caller restores the provider-active tag across it, for every program, not only tagged ones.

### Trigger 2: a nested AOT callback returning into a running evaluation

c's eval writes `f` into the realm, then calls dep's AOT `run` (`r()`). That runs dep's own direct eval: its entry
copies the shared object, now holding dep's `f`, into the **same** realm, and dep's eval writes 4 there. When `r()`
returns into c's still-running evaluation, nothing refreshes the realm from the shared object. So c's evaluation now
sees dep's `f`, and its exit carries dep's `f` into c's `__mod_f`. A caller-side push after the inner exit only
updates the shared object, not the realm: #7644 tried it, and it changed no row.

## Repros

Measured on 2026-11-28 on #7644 (`compileMulti`, standalone, QuickJS, IR path off and on, identical). The base is
origin/main e22715417c with #7644 merged in (#7572 has landed). node runs the same sources as `.mjs`.

Unless a row says otherwise, the entry is
`import { run } from "./dep"; import { run2 } from "./c"; export function main() { return run() * 10 + run2(); }`, and dep is
`function f() { return 3; } export function run() { eval("f = function () { return 4; }"); return f(); }`.

| row | trigger | source (c unless stated) | node | measured |
| --- | --- | --- | --- | --- |
| THROW1 | 1 | one module: `function f() { return 1; } function t() { throw 1; } export function main() { try { eval("f = function(){return 2}; t()"); } catch (e) {} return f(); }` | 2 | 1 |
| THROWCB | 1 | entry `const a = run2(); return run() * 10 + a;`; dep's `run` also calls an eval-made `h` through `[0].map(h)`; c `try { eval("f = function(){return 2}; t()") } catch (e) {} return f();` | 42 | 41 |
| STUCK | 1 | `const h = eval("(function () { return f(); })"); try { eval("t()"); } catch (e) {}` then `f = function () { return 5; }; return [0].map(h)[0];` | 45 | 41 |
| P1a | 2 | `const r = run; const v = eval("f = function () { return 2; }; r()"); return v * 10 + f();` | 82 | 84 |
| P1b | 2 | `const r = run; eval("f = function () { return 2; }; r()"); return f();` | 42 | 44 |
| X4 (probe) | 2 | `const r = run; return eval("f = function () { return 2; }; r(); f()");` | 42 | 44 |

- X4 shows trigger 2 directly: inside c's running evaluation, after `r()` returns, `f()` already answers dep's 4.
- A provider-side `throw` inside the eval (`eval("f = …; throw 1")`) already answers 2: the provider returns an error
  envelope, and the normal write-back and pull run.

THROWCB, STUCK, P1a and P1b are pinned as stated limits in `tests/issue-7644-eval-per-module-scope.test.ts`. Flip
them with this fix.

## Acceptance criteria

- **Trigger 1:**
  - THROW1 answers 2, THROWCB 42 and STUCK 45, on standalone, with the IR path on and off, under QuickJS.
  - After the throw, `__runtime_eval_provider_active` is back to its value before the eval.
  - The provider's evaluation depth is back to its value before the eval.
- **Trigger 2:** P1a answers 82 and P1b 42, with the IR path on and off, under QuickJS. The realm is refreshed from
  the shared object whenever an AOT callback returns into a running evaluation.
- **Tests:** each row is pinned by a test that fails on main (skipped where QuickJS is not built), plus a structural
  pin that runs everywhere.
- **Guards:** the ES5 test262 IR gate shows no pass → not-pass. Byte changes are limited to programs with a direct eval.
