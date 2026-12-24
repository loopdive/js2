---
id: 9090
title: "Prepared path: bare names of the methods the global object inherits, `toString` first"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
task_type: feature
area: ir
language_feature: global-object
goal: npm-library-support
sprint: current
parent: 7586
related: [7574, 8004, 8600]
---

# `{ toString: toString }` reads the method the global object inherits

## Problem

The npm package validator exports `toString: toString` without importing its own `toString`: the name is the global
object's, inherited from `Object.prototype`. The Prepared path refuses the program: "identifier "toString" is not in
scope" (main afad3265d0, 2026-12-24). Three things stand in the way:

- #7586 answers `hasOwnProperty`, `isPrototypeOf` and `propertyIsEnumerable` only, not the conversions.
- It needs a proof that no code writes the key. Any `o[k] = v` breaks it, and every larger package has one.
- A name some other module declares counted as bound everywhere (validator's `util/toString.js`).

## Implementation Plan

- `src/ir/realm/builtin-global-binding.ts`: a third answer for an inherited key, `"object-prototype-property"`. Code may
  write the key on `Object.prototype`, but no source names the global object (`this`, `globalThis`, …) other than in
  `typeof`, nor runs unseen text, so no own property can shadow it. The weaker proof "it does not escape" is not enough:
  `this["toString"] = f`, `this.valueOf()` and `globalThis.__defineGetter__(k, f)` pass it. A module's names count in that module only, unless a direct eval there may see them.
- `src/ir/bindings/identifier-read.ts`: `readsInheritedGlobal`; the read is the existing `global-object-property`, asked
  of `Object.prototype` (`readEvalGlobalVar`), with HasProperty, `typeof` and ReferenceError as they are.
- `src/ir/objects/source-plain-objects.ts`: a bare conversion name holds the Object family, as a member read does.
- `src/shared/intrinsic-prototype-writes.ts`: `sourceRunsUnseenCode`, out of `sourceMayWriteBindingUnseen`.

Acceptance: Node's answers for the value, its identity, a call, a method replaced or deleted at run time; still refused
where code can reach the global object. Quality: no second lowering of a global read, no new intrinsic.

## Result

- validator: 5 of 6 sample calls are Node's (it did not compile). `isURL` stops at `String.prototype.match` "in a
  program that may override Symbol.match".
- A name that only another module declares is unresolvable here: a ReferenceError at run time instead of a refusal.
- `tests/issue-9090-inherited-global-conversions.test.ts`; `tests/issue-7586-inherited-global.test.ts` has the new
  classifications. Its row for `$262` was red on main (the name compiles as absent since #8403) and is gone.
- `scripts/prepared-byte-identity.mts`: all 805 outcomes are those of main (2f48830dc8, 2026-12-24).

## Left out

- A program with a `this` or `globalThis` anywhere, a class's `this` included, is refused as before where it also writes
  computed keys.
- The bare names `constructor`, `__proto__` and the Annex B `__defineGetter__` family stay refused by name.
- A getter that code defines on `Object.prototype` under such a name sees `Object.prototype` as `this`, not the global
  object.
