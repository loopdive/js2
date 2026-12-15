---
id: 7998
title: "Module boundary: start-up runs once, a failed start-up closes the module, the host cannot write exported bindings"
status: ready
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7985, 7990]
assignee: "ttraenkler/claude-perf"
reasoning_effort: max
---

# Module boundary: start-up runs once, a failed start-up closes the module, the host cannot write exported bindings

A compiled standalone module lets its host do three things an ES module never
allows: run the top-level code a second time, call an export after the
top-level code threw, and overwrite an exported binding from outside. Each is a
correctness defect on its own. Each also makes every fact of the kind "this is
written once at start-up" false, so the whole-program facts of
[#7985](./7985-prepared-program-facts-constructors-fields-callees.md) depend on
this issue.

## Problem

An ES module is evaluated once. If evaluation throws, the module cannot be
used. An importer can read an exported binding but never assign to it. On the
Prepared standalone path today:

- the start-up function `__module_init` can be called again, and it runs the
  top-level code again;
- with `deferTopLevelInit: true`, exports still run after a start-up that
  threw halfway, on a half-built heap;
- an exported binding, also a `const`, is a mutable Wasm global that the host
  can write, and the module reads the written value.

## Measurement

Probes on a module compiled on the Prepared standalone path (main `68cde243`,
2026-12-15; scripts and outputs in
`.tmp/acorn-plan/review-7985/soundness/compiled/`, written by the soundness
reviewer of #7985; they become this issue's tests).

`probe-deferred-init.mjs`:

```text
imports: 0 exports: __module_init,kindIsSeven,rememberOnly,stillSame,who,__js_value_unsupported_site
--- A: an export is called before __module_init ---
kindIsSeven() before init -> threw Exception
kindIsSeven() after init -> 1
--- B: __module_init is called twice ---
stillSame() after one init -> 1
second __module_init() -> undefined
stillSame() after a second init -> 0
--- C: start-up throws midway, deferTopLevelInit: true ---
__module_init() -> threw Exception
kindIsSeven() afterwards -> 0
--- C: start-up throws midway, deferTopLevelInit: false ---
instantiation failed (no export can be called): Exception
```

`probe-exported-global.mjs`, with `export let limit = 7; export const fixed = 5;`
and two functions that read them (same result with and without
`deferTopLevelInit`):

```text
exports: __module_init (function), limit (global), fixed (global), readLimit (function), readFixed (function)
readLimit() = 7
host wrote limit.value = 99; readLimit() = 99
readFixed() = 5
host wrote fixed.value = 42; readFixed() = 42
```

Case A only looks right. The export above throws because it reads an object
that start-up creates. An export that does not is executed on the unbuilt
heap: with `var limit = 7` at top level, `limitNow()` returns 0 before
start-up, and a counter written before start-up is overwritten by it
(`probe-export-before-init*.out` in
`.tmp/acorn-plan/review-7985r2/soundness/compiled/`, main `c44cbb9c41`,
2026-12-15). A start-up that traps (an abort body, a stack overflow) behaves
like case C: `__module_init` throws a `RuntimeError` and the exports stay
callable (`trapped-startup.mjs` in
`.tmp/acorn-plan/review-7985r2/pipeline-fit/probes/`).

## Implementation Plan

Being drafted against main `c44cbb9c41` and reviewed with fresh context
(drafting brief `.tmp/acorn-plan/plans/child-7998.md`); this section is
replaced by the result before any code is written. The decisions the plan has
to take from the code:

1. **Where the behaviours come from**: where `__module_init` is emitted, which
   mechanism makes case A throw, what `deferTopLevelInit` changes, where a
   module binding becomes an exported global and why it is mutable for a
   `const`.
2. **Start-up runs once.** A second call does nothing, as an ES module does
   (and throws the first error again if the first run threw), or it throws.
3. **A failed start-up closes the module.** Every export throws afterwards.
   Whether the "not started" state of case A can be reused, and what the test
   costs per export call.
4. **Exported bindings are read-only for the host**: an immutable exported
   global with a private mutable one behind it, or a getter function. What
   tests and the documented embedding expect today, and what happens to
   JavaScript-environment output (its bytes must not change without the
   owner's approval).
5. **Scope**: the Prepared path on the standalone and WASI targets is
   required; whether the ordinary standalone pipeline shares the defect and
   the fix.

### Acceptance criteria

1. The three probes are tests that fail on main `c44cbb9c41` and pass with the
   change: a second start-up does not run top-level code again; after a failed
   start-up every export throws; a host write to an exported binding is
   impossible or has no effect on what the module reads.
2. An export called before start-up has completed throws, whatever it reads;
   so does every export after a start-up that threw or trapped.
3. JavaScript-environment output is byte-identical, or the plan names the
   change and the owner approved it.
4. Acorn corpus: 23 exact ASTs and 2 public APIs, raw and O4; call census per
   warm parse unchanged apart from the export entry test.
5. Code quality: the change extends the module that owns the module life cycle
   today; no second copy of the "started" test; fresh-context adversarial
   review recorded in the PR.
