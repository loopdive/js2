---
id: 8541
title: "IR path: Array.prototype methods on a proxy, through one shared function per object operation"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-g
depends_on: []
related: [7777, 8039, 8158, 8166, 8171, 8253]
---

# IR path: Array.prototype methods on a proxy

## Problem

On the Prepared path `Array.prototype.slice.call(new Proxy([1, 2], {}))` stops at run time with "call of a Proxy". The
Array algorithms read, test, write and delete with the realm's ordinary object bodies, which know no traps. Only the
member access, `in` and `Reflect` answer a proxy, and each such site writes the whole trap walk in place (#8171 filed
that duplication: one read costs about 3 KB of code).

ES2016 still misses `includes/get-prop`, `slice/length-exceeding-integer-limit-proxied-array` and
`reverse/length-exceeding-integer-limit-with-proxy` for this reason (124 files, main `eb67fb97`, 2026-12-22).

## Implementation Plan

One concept: an *object operation* ([[Get]], [[HasProperty]], [[Set]], [[Delete]]) of an object that may be a proxy.

- **`src/ir/program/dynamic-object-operations.ts` (new)** holds the operations' operands, answer types and helper
  symbols, and `objectOperation`, which a site calls. An object known to be no proxy keeps the realm call it has
  today, so a program without proxies compiles to the same bytes (`Array.isArray` alone gets shorter, see Result). Otherwise the site calls the operation's function.
- **The functions are lifted by the mechanism of #7777** (`src/ir/objects/to-primitive-helpers.ts`), one per operation
  the program calls. Its table takes parameter names and an answer type instead of the fixed conversion signature.
- **`dynamic-proxy.ts` supplies their bodies**: the proxy's internal method, which existed, else the realm's body. The
  member access, `in` and `Reflect` call the same functions, so the in-place copies go away.
- **The Array algorithms use `objectOperation` / `getNamedOf`** where they called `js.object.get` and its siblings:
  length, element, presence, write, delete, `constructor`, `@@isConcatSpreadable`.
- **`IsArray` has one definition** (`dynamic-array-species.ts`), which follows a proxy to its last target.
- **A program that holds proxies holds the well-known symbols.** A trap observes every key a built-in reads, so
  `concat` may not leave out `@@isConcatSpreadable` because the source never names `Symbol`.

Not in this issue: OrdinarySet with a receiver other than the target (`Reflect.set(t, k, v, proxy)`, a proxy without a
`set` trap), which `reverse` needs, `Proxy.revocable`, and iteration of a proxy.

### Acceptance criteria

- Correctness: answers, trap order and the target's final state agree with node for the methods in
  `tests/prepared-array-methods-on-proxies.test.ts`; no test262 file that passes on main is lost.
- Quality: no second path for a proxy in an Array algorithm (no `proxy` test in the Array modules but `IsArray` and the
  older abort of `Array.from` where its constructor returns a proxy); no in-place trap walk left at a member access; a
  program without proxies is byte-identical but for `Array.isArray` and accesses by a Symbol known only at run time.

## Result (2026-12-22)

test262, Prepared path, standalone; base main `66092419`, head this branch:

| Files | Base | Head |
|---|---|---|
| `built-ins/{Array,Proxy,Reflect,Object}` files that name `Proxy` or `Reflect.set` (429) | 181 pass, 10 timeouts | 191 pass, no timeout, none lost |
| the other files that name them, without TypedArray and ShadowRealm (110) | 8 pass | 8 pass, none lost |

Three of the ten gains were timeouts on the base, so they may be machine load. The other seven are real: ES2016
`includes/get-prop` and `slice/length-exceeding-integer-limit-proxied-array`, and
`concat/arg-length-exceeding-integer-limit`, `map/create-species-undef-invalid-len`,
`slice/create-proxied-array-invalid-len`, `Array/isArray/proxy`, `Proxy/apply/trap-is-undefined-target-is-proxy`.

Binary bytes of small programs (`var p = new Proxy({}, {}); var a = [1, 2, 3]; var o = { x: 1 }` plus the sites; base
main `eb67fb97`):

| Sites | Base | Head |
|---|---:|---:|
| none | 60,563 | 98,800 |
| 1 / 4 reads of `p` | 90,898 / 100,361 | 103,526 / 112,978 |
| 4 writes to `p` | 98,894 | 114,581 |
| 4 `in p` | 94,753 | 105,729 |
| five Array methods on a value that may be a proxy | 92,664 (stop at a proxy) | 165,995 |

A program with proxies pays a fixed 12 to 16 KB for the Symbol family and 26 KB for the shared functions its built-ins
call; a further read costs about 2.4 KB instead of 3.2 KB. A program that holds a proxy pays for the shared functions
of the Array methods it uses on ordinary arrays too (94,846 to 166,300 for five methods, the reviewer's measurement).
Compared by hash with the base `66092419`, programs without proxies are identical (15 programs), apart from 18 to 42
bytes less where `Array.isArray` is used.

The review of 2026-12-22 led to these changes: a proxy as `constructor` is no longer a TypeError in
ArraySpeciesCreate and TypedArraySpeciesCreate (its `@@species`, where it has one, is the run-time abort of any
other); a Symbol key known only at run time stops only where it is one of the symbols the realm left out, so `concat`
of a proxy that forwards answers; `ArrayBuffer.isView` answers for a proxy. The table of test262 results was measured
before them.

#8171 keeps the other internal methods: `getPrototypeOf`, `getOwnPropertyDescriptor`, `defineProperty` and their
siblings are still written at every site.

PR 8386 (revocable proxies) has to make `isArrayValue` throw for a revoked proxy: `concatSpreadable` runs it before the
Get, which is not observable only while no proxy can be revoked.

With #8441 merged (2026-12-22) ArraySpeciesCreate constructs the species, so a proxy as `constructor` answers where its
`@@species` is a function. A proxy as the species itself is the named run-time abort at every reader of it
(`readSpecies`), where the constructions' IsConstructor test would have taken it for no constructor.
