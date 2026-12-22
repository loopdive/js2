---
id: 8541
title: "IR path: Array.prototype methods on a proxy, through one shared function per object operation"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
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
  today, so a program without proxies compiles to the same bytes. Otherwise the site calls the operation's function.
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
- Quality: no second path for a proxy in an Array algorithm (no `proxy` test in the Array modules but `IsArray`); no
  in-place trap walk left at a member access; a program without proxies is byte-identical.
