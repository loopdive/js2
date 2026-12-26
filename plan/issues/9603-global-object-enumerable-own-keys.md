---
id: 9603
title: "Prepared IR path: the enumerable own keys of the global object (Object.keys, Object.defineProperties, Object.create)"
status: done
assignee: ttraenkler/gok
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: globals
goal: spec-completeness
sprint: current
related: [8045, 8414, 8718, 9011]
---

# #9603 — the enumerable own keys of the global object

## Problem

`Object.keys(this)`, `Object.defineProperties(o, this)` and `Object.create(p, this)` stop at the run-time abort
`native-realm:builtins:unmodelled:%GlobalObject%` on the standalone Prepared path. They list the enumerable own keys
of the global object through the kernel's `ownKeys`, which refuses the global object: the realm does not store the
built-in globals or the keys a Script declares, so its storage does not know all the object's keys.

The two walks that list the global object's keys already avoid this. A for-in (#8045) and
`Object.getOwnPropertyNames` (#9011) read the object's key table (#8718): the declared keys, the realm's globals, then
the keys its storage holds beside them.

Also, `Object.getOwnPropertyNames(this)` listed a Symbol key stored on the global object (`this[s] = 1`). The global
branch of the own-key list body did not apply the string filter of the ordinary branch.

## Measurement (2026-12-25, main 42e7ee0bf, census `--harness real`)

The ES5 files that enumerate the global object (grep of the ES5 scope for `defineProperties(…, this)`,
`Object.keys(this)`, `getOwnPropertyNames(this)`, `for (… in this)`, `Object.create(…, this)`,
`isFrozen/isSealed(this)`): 22 files, 21 pass. The only failure is
`built-ins/Object/defineProperties/15.2.3.7-2-18.js`.

Probes on the same head (strict Prepared entry, script goal) abort for `Object.keys(this)`,
`Object.keys(globalThis)`, the global object reached through a parameter, `Object.defineProperties(o, this)` and
`Object.create({}, this)`. A for-in, `getOwnPropertyNames` and `isFrozen(this)` work.

## Implementation Plan

- **Runtime** (`src/runtime/wasmgc/values/own-key-walk-bodies.ts`): `eachGlobalObjectName` becomes
  `eachGlobalObjectKey`, since it also walks the Symbol keys the storage holds; each caller filters the keys it
  lists. It takes an optional `word`, which asks for the enumerable keys only:
  - it skips the realm's globals, which are never enumerable;
  - it gives a declared key, which the storage may lack, its known attributes (writable, enumerable);
  - it reads a stored key's attribute word.

  `eachOwnOrGlobalKey` is `eachOwnKey`, but it walks the global object by its key table. It is the one dispatch the
  own-key lists and ObjectDefineProperties share. The attribute read that `eachOwnKey` inlined becomes the helper
  `ownAttributeWord`, which both walks use.
- `buildOwnKeyListDefinition` (`realm-array-bodies.ts`) takes the global branch for `"enumerable-strings"` too. Both
  branches run one per-key body, so the global branch also applies the string filter (the Symbol fix). The branch is
  an `if`/`else` instead of an early return, and the now unused `sameValue` operand is removed.
- `buildDescriptorsDefineDefinition` (`object-static-bodies.ts`) walks its properties argument through
  `eachOwnOrGlobalKey`.
- **Backend wiring**:
  - a requirement flag `enumerableOwnKeys` (`native-builtin-function-requests.ts`), set in `native-realm.ts` where
    the program uses `js.object.own-enumerable-names` or `js.object.descriptors-define`;
  - the flag reserves the kernel's `storedOwnKeys` where the realm holds the global object (`enumeratesStoredKeys`);
  - the descriptor reader passes the kernel's global-object operands.
- **IR** (`native-realm-requirements.ts`): `WALKS_GLOBAL_KEYS` adds the two operations, so the global object's key
  table lists the realm's names for them (`globalObjectKeys`).
- **IR** (`global-names-by-key.ts`, `script-function-properties.ts`): ObjectDefineProperties reads the value of every
  enumerable key, and the realm stores the value of a Script function only where a program reaches its key. The rule
  `everyValueRead` makes each Script function reached by `Object.defineProperties(o, g)` and `Object.create(p, g)`,
  where `g` may be the global object. A Script `var` already is a property there, since the object escapes.
  `SpelledKeys.keys` takes `"every"` for such a read.

Reuses:

- the key table (#8718), with `eachEnumerableGlobalKey`, `storedGlobalKeys` and `mayHaveUnstoredKey`;
- the rule list of `namesBesideGlobalObject` (#8897).

Removes the second dispatch on the global object and the duplicated attribute read.

**Acceptance criteria.**

- Correctness:
  - the target file and the probes pass;
  - the ES5 guard and the ES2015 guard lose 0 files against a clean main 42e7ee0bf;
  - the Prepared bytes of the proving programs do not change.
- Code quality:
  - one parameterised walk over the global object's keys serves `getOwnPropertyNames`, `Object.keys` and
    `defineProperties`;
  - one dispatch, `eachOwnOrGlobalKey`, chooses between that walk and `eachOwnKey`;
  - no copy of the attribute read.

## Result

Measured 2026-12-26 with the census (`--harness real --jobs 2`); the base is a clean main, 42e7ee0bf.

| Measurement | Base | Branch |
| --- | --- | --- |
| Target list: 22 ES5 files that enumerate the global object | 21 pass | 22 pass |
| ES5 guard (`/home/user/lanes/w5/es5-guard.txt`, 1,474 files) | – | 1,405 pass, 0 lost |
| ES2015 guard (600 files) | – | 532 pass, 0 lost |

- **Target list.** The file that now passes is `built-ins/Object/defineProperties/15.2.3.7-2-18.js`.
- **ES5 guard.** Every file that does not pass is a negative test, which the census skips, or
  `language/eval-code/indirect/global-env-rec-with.js`, which also fails on clean main.
- **ES2015 guard.** The 9 files that fail on the branch also fail on clean main. The branch passes 23 more files than
  the older base of aa831868f, a difference that also includes main's progress since then.
- **Byte identity.** `scripts/prepared-byte-identity.mts` gives the same bytes for all 805 proving programs on the
  base and on the branch.

Tests:

- `tests/issue-9603-global-object-enumerable-own-keys.test.ts` is new. It covers `Object.keys` (direct and through an
  alias), `Object.defineProperties` (values, and the TypeError), `Object.create`, and `getOwnPropertyNames` without
  Symbols.
- `issue-7609-a1-kernel-seal` changes the pinned `Object.defineProperties(o, this)` abort into an agreement with node.
- `issue-8897-prepared-global-object-keys` drops its `Object.keys(globalThis)` abort row.

The other failures in the related root test files occur on clean main as well:

- 18 in `issue-7354-f0`;
- `issue-8551`;
- `issue-8718` (one kernel per program);
- `native-realm-extensibility-ownership`.

Residual gaps:

- A computed read of a Script function's key (`this[k]`) still aborts: the function is not reached.
- A function whose `this` is the global object, passed to these calls, is not reached either.
- `Reflect.ownKeys`, `Object.getOwnPropertySymbols` and the integrity operations still refuse the global object as a
  partial receiver.
- `Object.assign`, `Object.values` and `Object.entries` of the global object were not measured.
