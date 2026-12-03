---
id: 7711
title: "Prepared path: Function.prototype.call with any number of arguments (no fixed cap)"
status: done
completed: 2026-12-03
created: 2026-12-03
updated: 2026-12-03
priority: high
feasibility: easy
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
related: [7684, 7557, 7560]
---

# `f.call(thisArg, …args)` with more than three arguments on the Prepared path

## Problem (measured)

On main `0f7f9424` (integration lane, #7684 M1), acorn's `finishNode` does
`finishNodeAt.call(this, node, type, pos, loc)` — four arguments after
`thisArg` — for every AST node. The realm's built-in caller answers `call`
by reading a fixed `1 + CALL_ARGUMENTS` (= 4) elements of the argument vector
and choosing among `__call_fn_method_0..3` by the vector's length
(`src/ir/program/dynamic-function-methods.ts`, `CALL_ARGUMENTS = 3`); a fifth
element is the run-time abort "Function.prototype.call with more than 3
arguments after thisArg". Repro (traps at `__js_value_unsupported_at` <
`__realm_builtin_caller` < `__call_fn_method_3`; with three arguments it runs):

```js
function fna(node, type, pos, loc) { node.type = type; node.end = pos; return node; }
function P() { this.e = 5; this.l = null; }
P.prototype.fin = function (node, type) { return fna.call(this, node, type, this.e, this.l); };
if (new P().fin({type:""}, "Program").end !== 5) throw new Error("bad");
```

`apply` and a bound function's [[Call]] already pass a list of run-time length:
they build an argument vector and call through `js.closure.apply-arguments`.
Only `call` has the fixed cap. (`apply`'s `LIST_LIMIT` of 10 000 elements is
an engine-like resource bound, not an arity cap, and stays.)

## Implementation Plan

**Target structure.** `call` joins `apply` and the bound [[Call]] on the one
vector path, so no arity constant remains:

1. `src/ir/program/dynamic-function-methods.ts` — `call` becomes
   `Call(this, thisArg, args)` with `args` = the caller's vector from index 1:
   `js.closure.arguments(vector, 1, null)` then
   `js.closure.apply-arguments(receiver, thisArg, list)` — the same two
   callables `boundCall` uses. Delete `CALL_ARGUMENTS`, the per-arity
   `passing` chain and its abort. `thisArg` is `argumentOf(vector, 0)` (the
   caller's first read, `call.args[0]`); `CallerCall.values` then has no user
   and is removed.
2. `src/ir/program/dynamic-builtin-call.ts` — the caller reads
   `BUILTIN_ARGUMENTS` elements whether or not `call` is spelled (the
   `calls ? 1 + CALL_ARGUMENTS : …` branch goes).
3. `src/runtime/wasmgc/values/builtin-caller-bodies.ts`
   `buildArgumentsDefinition` — honour its documented contract "followed by
   another's (null: none)": a null tail contributes no elements (today it
   traps in `ref.cast`). Guard the tail's unpack and copy on non-null; no new
   callable.
4. `src/ir/program/native-invocation-requirements.ts` / requirement plumbing —
   `apply-arguments` and `arguments` are now demanded where `call` is spelled,
   not only `apply`/`bind`; adjust whatever gates their emission (and the doc
   comments that say "only a program that spells `apply` or `bind`").

**Reuses** `boundCall`'s splice + vector-apply pair; **removes** the per-arity
`__call_fn_method_N` ladder that duplicated the vector path for `call`.

**Byte cost.** Prepared programs that spell `call` change bytes (the ladder is
replaced by the vector apply; the caller reads one element fewer). Measured
with `check:prepared-bytes` base vs head; listed in the PR. Ordinary
pipeline / gc output must be byte-identical (no shared code touched).

**Semantics to keep.** The dispatcher over a vector must give the callee the
same `this` handling (strict vs sloppy, the "sloppy callee given
undefined/primitive this" aborts in `tests/issue-7557-function-call.test.ts`),
`arguments.length`, and missing parameters as `undefined`, as the
fixed-arity method call did; the existing #7557/#7560 tests must pass
unchanged except the "more than three arguments after thisArg" abort row,
which becomes an agreement case.

**Code-quality acceptance.** Net deletion in `dynamic-function-methods.ts`; no
arity constant or per-arity branch left for `call`; `call`, `apply` and the
bound [[Call]] end in the same `apply-arguments` call; no new callable kind.

## Acceptance

- The repro runs on the Prepared standalone path.
- New `tests/issue-7711-function-call-arity.test.ts` agrees with node for:
  0..6 arguments after `thisArg`; fewer arguments than parameters
  (`undefined`); more than parameters; `arguments.length` in the callee; a
  method using `this`; `call` held as a value and `call.call`.
- `tests/issue-7557-function-call.test.ts`, `tests/issue-7560-apply.test.ts`,
  `tests/issue-7560-bind.test.ts` pass.
- Gates green; ordinary/gc bytes identical; prepared byte delta reported.

## Result

- `call` now ends in `callSpliced` (`js.closure.arguments` then
  `js.closure.apply-arguments`), which the bound [[Call]] shares; `CALL_ARGUMENTS`,
  the `__call_fn_method_N` ladder and `CallerCall.values` are gone, and the caller
  reads `BUILTIN_ARGUMENTS` elements in every program. `buildArgumentsDefinition`
  takes a null tail as an empty one (no allocation: the head's array is the
  zero-length copy source). The `apply-arguments` / `arguments`
  callables are demanded by their call sites, so no gate changed. `CallerCall`
  narrows `BuiltinCall.argumentVector` instead of a duplicate `vector` field.
  Net −3 src LOC (LOC gate, base `63877b0e`).
- Repro runs (base: `RuntimeError: unreachable`). Bytes, local probe
  2026-12-03 on `841c7db7`: a three-argument `f.call` program 51 636 → 51 530 B.
- Tests (local, 2026-12-03): `issue-7711-function-call-arity` 3/3;
  `issue-7557-function-call` all pass (its >3-argument abort row removed);
  `issue-7560-bind`'s "call bound to a function, called with more than three
  arguments" abort row moved to an agreement in the #7711 test. The #7560
  "missing body" abort rows in `issue-7560-apply` and `issue-7560-bind` also
  failed on base `841c7db7`: #7716 gave `Array.prototype.join` a body, so they
  now use `reverse`, which the realm still lacks.
- Bytes (2026-12-03, head `d6f6c94b` vs `origin/main` `63877b0e`):
  `check:prepared-bytes` identical (its fixtures do not spell `call`);
  `byte-diff-corpus --corpus sample` IDENTICAL (2226 binaries).
- Adversarial review (fresh agent): no blockers or correctness bugs (probes vs
  node: strict/sloppy `this`, `arguments.length`, non-callable receiver,
  built-in and bound callees, `call.call`, `call.apply`, throws; 300k-call loop
  179 ms head vs 183 ms base). Fixed: per-call empty-array allocation,
  duplicate vector field, tuple parameter, stale test header. Left: the inline
  null-carrier constant repeats a pattern in four other modules (pre-existing;
  follow-up cleanup).
