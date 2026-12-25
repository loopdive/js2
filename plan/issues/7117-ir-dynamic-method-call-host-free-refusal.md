---
id: 7117
title: "IR: dynamic method calls answer `undefined` off the host lane — keep them legacy until brand dispatch exists"
status: done
completed: 2026-10-25
pr: 6845
sprint: current
created: 2026-10-22
updated: 2026-10-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: max
task_type: bugfix
area: ir
goal: ir-full-coverage
parent: 7106
assignee: "ttraenkler/session-d"
# 2026-10-22 (#7117): one guard line in the scan's dynamic method arm plus the
# `dynamicMethodCallIsExact` predicate it calls.
loc-budget-allow:
  - src/ir/select.ts
func-budget-allow:
  - src/ir/select.ts::dynamicUsesAreMoveOnly
  - src/ir/select.ts::scanExprInner
---

# IR: dynamic method calls answer `undefined` off the host lane

Parent: [#7106](7106-ir-test262-harness-units.md). This is live wrong code on
origin/main, found while doing #7106 Stage 4.

## Problem

The move-only scan admits `recv.m()` and `recv.m(x)` on a dynamic receiver
(#3053 U2 / #2949). from-ast lowers that through the generic
`__ir_dyn_method_call_N` → `__extern_method_call`:

- On the host lane, `__extern_method_call` is the real JS call.
- Off it (standalone, wasi, the native regime), the native object runtime
  (`object-runtime.ts` §`__extern_method_call`) dispatches only open-`$Object`
  methods and the instance/vec/closure property bags. The source comment
  says so: the brand arms for primitives, vecs and Map/Set are "Slice-4 …
  they return undefined here for now". Only the string runtime's
  `charCodeAt`/`slice`/`concat` fast path is exact for a string receiver.

Legacy handles the same call sites with brand dispatch by method name
(`standalone-primitive-tail.ts`, the array and string method compilers), so
the IR and legacy disagree.

**Measured on origin/main (bcfdc55a5e), JS module, standalone.** In
`tests/issue-7117-ir-dynamic-method-call-host-free.test.ts`, `t(x) {
return x.toString(); }`, `u(s) { return s.toUpperCase(); }` and
`k(list) { return list.indexOf(2); }` were all IR bodies. Each was called
with a vec or string and also with an object literal, so legacy keeps the
parameter as externref and ABI parity holds. `run()` returned **101010**;
node returns 111111. Every vec or string receiver was wrong, and every
object-literal receiver was right.

## Fix (stopgap)

There is a new backend capability, `host-dynamic-method-call` (wasmgc with
host imports). Without it, the scan's dynamic method arm refuses any call
whose method name is a **built-in prototype method name**
(`BUILTIN_PROTOTYPE_METHOD_NAMES`, `src/ir/core/builtin-method-names.ts`, a clean
`ir-core` leaf: a fixed
189-name source list, never read from the compiling host). Such a function
stays legacy. Three forms stay admitted:
- a user method name that collides with no built-in (`o.inc()`, `o.label()`),
  which the open-`$Object` / instance / closure dispatch serves exactly;
- `charCodeAt`, through the string runtime's exact fast path;
- the narrow literal `replace(/_/g, "")`, which has its own native helper.

**What the name-based cut loses.** The gate reads only the method NAME, so a
user method whose name is also a built-in's — `c.get(k)`, `o.set(k, v)`,
`o.add(x)`, `o.has(k)`, `it.next()`, `o.push(x)`, `o.then(f)`, `o.delete(k)`,
… (about 190 names) — is refused too, and its function goes legacy where main
claimed it and ran it correctly (measured: `function get(c, k) { return
c.get(k); }` on object literals, standalone — main IR + correct, this PR
legacy + correct). That is a claim loss, not a wrong result. #6851's
per-(method, arity) runtime wrapper (`irDynamicMethodCallNeedsWrapper`)
dispatches by brand at run time and lifts the name cut.

The same predicate also decides the planned member-closure arm (#7110's
`plannedClosureDynamicMethodCall`), which used to refuse EVERY dynamic method
call on every lane. A planned closure calling an uncolliding user method
(`o.label()`) is now an IR body on standalone and correct (probed); built-in
names there stay legacy as before.

The host lane (`semanticProviders: "host-assisted"`, host imports allowed) is
byte-identical: the capability holds, so the predicate always answers true. A
DEFAULT build is the native-first regime, projected as standalone, so the gate
fires there too — those functions go legacy and return the node-correct
value where main returned 101010.

The first cut refused every dynamic method name off the host lane. The
required guard suite caught it: `tests/issue-4780-devirtualization-routes.test.ts`
pins `opaque(o) { return o.inc(); }`, which has two fnctor receivers, to the IR's
dynamic ladder. Narrowing the refusal to built-in names keeps that pin.

The real fix is a per-(method, arity) runtime wrapper with legacy's brand
dispatch, after which this refusal can be lifted. That is a follow-up
(#7106 Stage 4, option (a)).

## Not fixed here

`j(list) { return list.join(", "); }`, called with a vec and with an object,
is ALSO wrong in legacy on standalone: legacy's own any-receiver `join` misses
the vec brand. With this fix the result is legacy's, which is wrong in the
same way. Measured: `j([1, 2])` returns `undefined`-shaped.

## Acceptance

`tests/issue-7117-ir-dynamic-method-call-host-free.test.ts`:
- On standalone, `t`, `u` and `k` are not IR bodies and `run()` equals node
  (111111).
- On the host lane (`semanticProviders: "host-assisted"`), `t`, `u` and `k`
  stay IR bodies and `run()` is 111111.
- On a default (native-first) build, `t`, `u` and `k` are not IR bodies and
  `run()` is 111111.
- A user method name (`o.label()`) stays an IR body on standalone and is correct.
- The required guard suite (`scripts/run-guard-suite.mjs`) passes.
