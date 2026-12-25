---
id: 9073
title: "IR path: ArraySpeciesCreate constructs a species that is a proxy and fills a proxy it makes"
status: done
completed: 2026-12-24
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/claude-es2016
depends_on: [8541, 8684, 8690]
related: [8070, 8518, 8522, 8559]
---

# IR path: ArraySpeciesCreate with a proxy

## Problem

On the Prepared path (standalone), the Array.prototype methods that build their answer by ArraySpeciesCreate (concat,
filter, map, slice, splice, flat, flatMap) stop at run time in two cases:

1. The species constructor answers a proxy: "ArraySpeciesCreate constructing a Proxy"
   (`unlessProxyMade`, `src/ir/program/dynamic-array-species.ts`). The elements are CreateDataPropertyOrThrow on that
   object, which for a proxy is its `defineProperty` trap; the sites called the realm's `js.object.create-index`, which
   knows no trap, so the abort was the honest answer.
2. The species is itself a proxy: "call of a Proxy". `readSpecies` split the species by the builders' `splitKinds`,
   which aborts on a proxy kind, and the construction (`constructValue`) knew no proxy's [[Construct]].

ES2016's only Array failure is case 1: `built-ins/Array/prototype/splice/create-species-length-exceeding-integer-limit.js`
(daily CI 2026-12-24, head `cbb0964ceb`: ES2016 121/124; `/home/user/lanes/es2016/report.md`, group 1).

## Implementation Plan

Measured 2026-12-24 on main `4d79badb88`, `prepared-census.mts --harness real`:

| Set | Files | Pass on main |
|---|---|---|
| `Symbol.species` and `Proxy` under `built-ins/Array`, `TypedArray`, `TypedArrayConstructors` | 7 (all Array) | 5 |
| Every file mentioning `species` or `Proxy` in Array.prototype.{concat,filter,map,slice,splice,flat,flatMap} | 93 | 76 |

Of the 17 not passing, 10 are `$262.createRealm` (Session E's lane, out of scope), 5 are `create-species-non-ctor.js`
(a built-in non-constructor species, "ArraySpeciesCreate with a built-in constructor"), 1 is the target and 1
(`splice/property-traps-order-with-species.js`) needs a proxy whose handler is a proxy. Measured yield: 1 file (the
ES2016 target). TypedArray species with a proxy has no test262 file.

Structure:

- **Construct (case 2)**: `arraySpeciesCreate` and the RegExp species copy (`regexp-species.ts`) construct by one
  `constructSpecies` (`dynamic-proxy-invocation.ts`), the [[Construct]] that Array.from/of (issue 8684) already use:
  `constructSharing` is the body `constructAnyOr` and `constructSpecies` share, and it calls the program's shared
  construction (`CONSTRUCT_HELPER`) for a proxy where the program shares functions. The species is read by a new
  `readProxySpecies` (`dynamic-symbol.ts`) next to `readSpecies`: the same read with the `splitKinds` that answers a
  proxy. `speciesConstructor` (`dynamic-promise-capability.ts`) writes that `{ ...b, splitKinds: … }` inline; that
  duplicate is issue [9108](9108-ir-species-constructor-proxy-read.md) (left out here because PR 8917 rewrote that
  file's imports while this was written).
- **Define (case 1)**: the species sites define their elements by `createIndexOrThrow` (`dynamic-object-statics.ts`,
  issue 8690's CreateDataPropertyOrThrow through the trap), never by `createIndex`. Where the object may be a proxy and
  the program shares functions, a site calls one shared function per module (`CREATE_INDEX_HELPER`, registered like
  `ARRAY_FROM_HELPER`), whose body is the proxy define; so the trap's define is written once, not at every site.
  `dynamic-array-like.ts` gets an `ElementDefine` that `appendAt`, `selectInto` and `copyPresent` take (`speciesElement`
  where a define is passed as a value; `map` and `concat` call `createIndexOrThrow` directly), with `createIndex` as
  `appendAt`'s default, so the 17 other collectors of a new list are unchanged. `unlessProxyMade` is deleted.
- **Duplicate removed**: the CreateDataProperty attributes object was built twice (`newDataProperty` in
  `dynamic-ordinary-set.ts`, inline in `createIndexOrThrow`); it is now `dataPropertyAttributes` in
  `dynamic-define-property.ts`, next to `defineOnProxy`.
- **No cost without a proxy**: `createIndexOrThrow` emits only `createIndex` where `object` cannot be a proxy
  (`mayBeProxy`), and `constructThroughProxies` emits only the old construction where the species cannot be one.

Acceptance:

- The target file passes; no file of the 93-file set and no file of the ES5 guard goes from pass to not-pass.
- Node agreement for each of the seven methods into a logging proxy, a refusing and a throwing `defineProperty` trap,
  a proxy species with and without a `construct` trap, a proxy of no constructor and a revoked one
  (`tests/issue-9073-array-species-proxy.test.ts`).
- Programs without a Proxy compile to byte-identical Wasm.
- Code quality: no new duplicate; one CreateDataPropertyOrThrow (`createIndexOrThrow`) and one attribute builder
  for all callers; one species construction (`constructSpecies`); the new pieces sit next to their siblings
  (`readProxySpecies` by `readSpecies`, `dataPropertyAttributes` by `defineOnProxy`, `speciesElement` by `appendAt`).
- Size: a program with a Proxy pays the proxy define once per module, not once per species site.

Still refused by name (next slices): a species that is a built-in non-constructor such as `parseInt` (5 files, "with a
built-in constructor"; IsConstructor's TypeError belongs in `unlessBuiltinSpecies`), a proxy whose target is a built-in
constructor ("a forwarded proxy with a built-in constructor"), a proxy whose handler is a proxy.

## Result

Census 2026-12-24, base main `911872249e` vs this branch, `--harness real --jobs 2`:

| Set | Base pass | Branch pass | Won | Lost |
|---|---|---|---|---|
| 93 species/Proxy files above | 76 | 77 | 1 | 0 |
| ES5 guard: the 259 files of `/home/user/lanes/s5.txt` under Array, Promise, Proxy, Object.defineProperty | 259 | 259 | 0 | 0 |

Size, 2026-12-24, base main `911872249e`, standalone Prepared, bytes of the Wasm (`print` = `console.log`):

| Program | Base | Branch, define per site | Branch, shared define | Growth |
|---|---|---|---|---|
| 10 programs without a Proxy (Array.from, the seven methods, species reads, array-likes) | — | identical sha256 | identical sha256 | 0 |
| `new Proxy({}, {})` + 1 `map` | 109,574 | 115,614 | 115,375 | +5.8 KB (+5.3 %) |
| `new Proxy({}, {})` + 5 `map` | 122,122 | 140,525 | 127,912 | +5.8 KB (+4.7 %) |
| `new Proxy({}, {})` + each of the 7 methods once | 186,149 | 212,934 | 189,891 | +3.7 KB (+2.0 %) |
| `new Proxy({}, {get})` + 1 `map` | 112,074 | 118,116 | 117,876 | +5.8 KB (+5.2 %) |
| a proxy of an array, `slice.call` + `concat` | 182,432 | 193,317 | 186,197 | +3.8 KB (+2.1 %) |
| a proxy of a function + `flat` + `filter` | 115,412 | 124,553 | 121,215 | +5.8 KB (+5.0 %) |

- A program with a Proxy pays the proxy define (`__create_index_or_throw`) once, about 4 to 6 KB; each further species
  site adds nothing over base. Before the shared function every site paid about 3 to 4 KB (5 `map`: +18.4 KB).
- Two stale abort pins were turned into Node agreement: `tests/issue-8518.test.ts` (splice into a species proxy, and
  splice of a proxy receiver, which already ran on main) and `tests/issue-8522.test.ts` (flat into a species proxy).
