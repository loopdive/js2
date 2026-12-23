---
id: 8602
title: "IR path: a proxy of a function is callable wherever a built-in takes or calls a function"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-22
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-f
depends_on: [8541]
related: [7557, 8039, 8158, 8254, 8398, 8578]
# 2026-12-22 (#8602): +2 lines. The one fill of ToPropertyDescriptor names the realm's callable test for proxies.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# IR path: callable proxies as callbacks

## Problem

`new Map([[1, 2]]).forEach(new Proxy(function () {}, {}))` throws a TypeError on the Prepared path. A proxy has [[Call]]
where its target has one (§10.5.14 step 7), so every built-in that takes a function takes such a proxy.

**Measured on main 28ebd46b, 2026-12-22** (standalone, Prepared, one small program per row, the callback a proxy with
an `apply` trap, the answer compared with node):

| Built-in | Answer |
| --- | --- |
| `Map.prototype.forEach`, `Set.prototype.forEach` | wrong (TypeError) |
| `map`, `filter`, `forEach`, `some`, `every`, `find`, `findIndex`, `reduce`, `reduceRight`, `sort` of an Array | wrong (TypeError) |
| `Array.from`, `%TypedArray%.from`, `map`, `filter`, `sort` of a TypedArray | wrong (TypeError) |
| `JSON.parse` with a reviver | wrong (the reviver is ignored) |
| `new Promise(executor)`; the `set` that `new Map(list)` calls | wrong (TypeError) |
| `get` of a property descriptor | wrong (TypeError) |
| `valueOf`, `toString`, `@@iterator`, `next` | wrong |
| `bind`, `String.prototype.replace`, `toJSON` | named abort |

## Cause

Two decisions are written at each site for function values alone.

- **"Is it callable?"** is `holds(value, ["function"])` or the intrinsic `js.value.is_function` at 17 sites. Both answer
  `false` for a proxy, which is a kind of its own.
- **"Call it"** goes to the program's closure dispatcher, whose last arm knows built-ins and else throws "Value is not
  callable". Only a call written in the source is split into a proxy arm first (`expandInvocation`), and
  `Function.prototype.call` and `Reflect.apply` each repeat that split.

## Implementation Plan

One answer for each decision, below the sites.

- **Call.** The dispatcher's built-in arm accepts a proxy too and hands it to the realm's built-in caller
  (`dynamic-builtin-call.ts`), whose first arm is the proxy's [[Call]] (`proxyCall`,
  `dynamic-proxy-invocation.ts`). Every call that reaches the dispatcher runs the `apply` trap: a callback, a conversion
  method, a trap that is a proxy, the target of a bound function. A program that holds `Proxy` therefore has the built-in
  caller (`callsBuiltinsThroughValues`).
- **Is callable.** `callable(instr, value)` beside `holds` in `dynamic-value-chains.ts`: the function test, and where the
  value may be a proxy the new realm contract `js.object.proxy-callable`, which walks to the innermost target. Every
  site that decided for functions alone asks it.
- **Accessor halves** and the conversion of an array's new `length` are tested and called in the realm, not in the IR:
  ToPropertyDescriptor and ArraySetLength ask the same contract (`realmCallableTest`),
  and the two tests that let a function through (the definition, the accessor's call) let a proxy through
  (`orProxyTest`).
- **What goes away.** The call half of `expandInvocation`, the proxy split in `Function.prototype.call`'s rung and in
  `Reflect.apply`, and the two argument forms of `proxyInvoke`: its call and its construction become two functions over
  one argument vector.
- **Boundaries.** `src/runtime/wasmgc/values/proxy-realm-bodies.ts` (body), `native-realm-proxies.ts` (row),
  `closure-method-body.ts` (dispatcher arm), `descriptor-record-bodies.ts`, `ordinary-object-descriptor-definitions.ts`
  and `builtin-function-property-bodies.ts` (accessor halves).

**Left out:** [[Construct]] of a bound proxy (`new (new Proxy(C, {}).bind(null, 1))()`, a named abort as before), `instanceof` a proxy (its `prototype` read and `@@hasInstance`, issue 8589), a proxy as the
constructor of a species, `JSON.stringify` with a replacer (missing for every function).

### Acceptance criteria

- Each row of the table agrees with node, or is listed under Result with its reason.
- A proxy whose target is not callable is a TypeError where a function is required and is ignored where a non-callable
  is ignored (`then`, a reviver).
- A program without `Proxy`, `JSON.parse` and `bind` compiles to the same bytes (`JSON.parse` now tests its reviver in
  the IR, so the realm body no longer does; `bind` and `apply` ask one test instead of an arm per kind).
- No file that creates a Proxy loses a pass.
- Quality: no site tests for a proxy to decide whether to call it.

## Result (2026-12-22, base c4a9f293, standalone, `TEST262_COMPILER_PATH=ir`)

Every row of the table agrees with node, and so do a setter, `Function.prototype.call`, `apply` and `Reflect.apply`,
`then`, `catch`, `finally` and a thenable's `then`, a trap that is itself a proxy, and the conversion of an array's
`length` (`tests/issue-8602-prepared-callable-proxies.test.ts`; the count of `apply` traps is compared too).

| Check | Before | After |
| --- | --- | --- |
| 831 test262 files: all 494 that create a Proxy, 337 of the built-ins touched | 506 pass | 506 pass, none lost |
| Bytes of 34 programs without Proxy and `JSON.parse` | | 32 the same; `bind` 104 bytes smaller; one that uses the object `JSON` as a value 21 larger |

test262 passes no callable proxy as a callback in a file that nothing else blocks, so the gain is in programs, not in the
count.

**Review.** A reviewer without the author's conclusion found: `new` of a bound proxy had become a TypeError a program can
catch (now the named abort again); the `length` conversion still decided for functions alone (fixed); a second callable test
in `dynamic-prototype-methods.ts` (now `callable`); `proxyConstruct` too long (split). Kept: `typeof` walks to the
innermost target itself, because it needs that target's kind and not only whether it is callable.

**Second review (Session O, 2026-12-22, 244 programs against node).** One new wrong answer, fixed: `bind` did not ask its
target's [[GetPrototypeOf]] (§10.4.1.3 step 1), so a proxy's trap never ran and the bound function of a derived class had
the wrong [[Prototype]]. `bind` now asks first and links a function. A trap that answers `null` or an object that is no
function is a named abort: the realm links a function to a function only. The bound function of a generator function still
has %Function.prototype%, as before. In a program with `Proxy` or a derived class `bind` grows by 1,769 bytes; without
either it is the same. A proxy as the newTarget of an ordinary constructor (`Reflect.construct` in a `construct` trap) is
a TypeError on the base too: issue 8645. The 116 test262 files of the function, proxy, Reflect and class directories that use `bind` have the same
verdicts before and after (64 pass).

**On the queue train (2026-12-23, base eb2e2fe0).** The 831 files again: 578 pass before and after, every verdict the same.
Session O found one more wrong answer: `instanceof` with a proxy on the right said `false`, because OrdinaryHasInstance
still asked for a function value. It now asks `callable` and reads `prototype` through the proxy. A proxy on the left stays
a named abort. `Array.of` and `Array.from` with a proxy of a constructor as `this` make a plain array, on the base too:
issue 8645.

**With #8360 (2026-12-23, main 63868a62).** `js.object.json-parse` takes `null` for "no reviver" since this change;
`JSON.rawJSON`, which landed meanwhile, passed `undefined` and threw. It passes `null` now.
