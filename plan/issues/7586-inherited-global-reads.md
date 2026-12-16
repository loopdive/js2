---
id: 7586
title: Resolve inherited global method reads in standalone Prepared code
status: done
created: 2026-11-27
updated: 2026-12-16
completed: 2026-12-16
priority: high
goal: core-semantics
---

## Problem

A bare name can resolve through the script global object's [[Prototype]], `Object.prototype` (§9.1.1.2.1 HasBinding
is HasProperty). On main 2026-12-08 the Prepared path refused
`var o={}; typeof hasOwnProperty, o.hasOwnProperty===hasOwnProperty, isPrototypeOf, propertyIsEnumerable` with
`identifier "hasOwnProperty" is not in scope`, while `o.hasOwnProperty` already read the realm's function object.

## Implementation Plan

Rebuilt 2026-12-16 on main `a68dffe52f1` (replaces fork PR #7536, whose own absence guard main has since gained:
`realmGlobalMayHold` keeps every `Object.prototype` key out of the absent-name fold, #8004).

- **Module:** `src/ir/builtin-global-binding.ts` owns how a name nothing binds resolves (`UnboundGlobalName`). It gains
  a third answer, `"object-prototype"`, for a key the global object holds only through `Object.prototype`
  (`inheritedGlobalKey`, next to `realmGlobalMayHold` in `program/builtin-prototype-keys.ts`), given by the same proof
  that answers `"absent"` (no store or declaration of the name, no `__proto__` write, the global object does not
  escape, no write of the key on any realm object). Where code may write it, the read stays unresolved.
- **Reuse:** `realmIntrinsicRead` (`identifier-read.ts`) maps `"object-prototype"` of a native method to
  `objectPrototypeMethodId`, the id `dynamic-member-reads.ts` uses for `o.hasOwnProperty`, so the identity is shared.
  Function-value discovery (`readsDynamicGlobal`), the value-callee path and `typeof` already ask
  `realmIntrinsicRead`; realm requirements derive from the emitted intrinsic read. No new proof, no new resolver hook;
  the PR's old duplicate (`unchangedUndeclaredGlobal`, `inheritedGlobalIntrinsic`) is not reintroduced.
- **Quality criterion:** one classification, one id mapping; no per-site special case.
- **Correctness criteria:** `tests/issue-7586-inherited-global.test.ts` (identity of all three native methods, call
  through the value and bare call TypeError, shadowing, refusal where the key may be written, conversions and host
  names unresolved, classification table); 0 ES5 pass→fail on the IR path in an affected subset.

## Results

See the PR body for the subset comparison and the adversarial review.
