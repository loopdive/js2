---
id: 9190
title: "guardKeys: object[key] finds only what the program stored"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: property-access
goal: npm-library-support
loc-budget-allow:
  # 2026-12-25: a documented public option that every entry point obeys; the builder's record of the texts it made
  # constants (8 lines, it alone sees them); one shared `elementKey` in place of two copies, and its import.
  - src/index.ts
  - src/ir/builder.ts
  - src/ir/from-ast.ts
---

# #9190: `guardKeys`, a guard for computed keys

`object[key]` with a key from outside is how data reaches what all code of a program shares: `o["__proto__"]` is
Object.prototype, `o["constructor"]` a constructor, `list["constructor"]["constructor"]` even the `Function` that runs
a text. The checker of #9067 can prove that a file leaves the shared objects alone, but gives up on many files for this
one reason. A guard at run time closes it.

## What it does

`compile(source, { guardKeys: true })`, `--guard-keys`. It implies `ir`, so that no build leaves it out in silence.

| Access                                                   | Without                       | With `guardKeys`            |
| -------------------------------------------------------- | ----------------------------- | --------------------------- |
| `o[key]`, where `key` names what the program stored      | the value                     | the same                    |
| `o[key]`, `__proto__`, `constructor` or a built-in's name | the object of the language    | `undefined`                 |
| `o["__proto__"]` as a computed key, stored               | changes the prototype of `o`  | an own property of `o`      |
| `Math[name]`, `globalThis[name]`, `Array.prototype[name]` | the built-in                  | `undefined`                 |
| an index, a Symbol, own `length` and `name`              | the value                     | the same                    |
| `o.constructor`, `o["constructor"]`, `o[NAME]`           | the constructor               | the same: the key is spelled |

- **Spelled** is a key that stands as a text in the brackets, or the name of a `const` that is declared with one, in this
  module or an imported one. The checker and the guard ask the same function (`spelledKeys`, `object-flow/keys.ts`), so
  what the one counts on the other does.
- The guard covers reads, stores, compound assignments, calls (`o[key]()`), patterns (`{ [key]: x }`), optional chains,
  `super[key]`, and proxies: where a proxy has no trap, its target is read with the guard; a trap's answer stands.
- What counts as the language's: any object that the realm made, and the two non-enumerable links of a function and its
  prototype object: a function's `prototype`, and a `constructor` whose value has a `prototype` itself.
- A store under `prototype` of any function fails, as on a class. Else data could replace what its instances inherit, more
  easily than without the guard, because the read before it finds nothing.

### Limits

- What the program puts on a built-in (`Array.prototype.last = …`) is not found by a computed key either.
- A class that the program stores as non-enumerable `constructor` counts as the language's link.
- The accessors of built-ins (`typedArray["length"]`, `map["size"]`) and `name` of an error or a built-in are the
  language's: `undefined` by a computed key.
- A setter `__proto__` that the program itself defines does not run for a store by a computed key.
- `const A = B`, a default import and the members of an `enum` or a namespace import spell nothing.
- A proxy or a bound function that the program stores as `constructor` is found.
- A store of `prototype` through `super[key]` with a function as `this` is not refused.
- `Reflect.get`, `Reflect.set`, `Object.assign` and the other functions of the language are not guarded, and `delete`
  needs no guard: it reaches own properties only.
- The guard holds for the whole program, not for one package of it.

## Implementation Plan

1. **Front end** decides which keys are spelled, and nothing else, in one place that every lowering of a computed key asks
   (`ir/dynamic/guarded-keys.ts`): `guardedKey` makes the spelled ones constants to their access, and hides from it any
   constant that the lowering found by itself (`let k = "constructor"`). Hiding the definition, instead of a flag on the
   instruction, keeps every reader of constant keys (direct string calls, prototype methods, own-data groups) out of the
   picture.
2. **Legalization** (`dynamic-member-access.ts`): a `MemberSite` is `guarded` where the source wrote it. Its string keys
   go through `dynamic-guarded-keys.ts`; Symbols, indexes and the built-ins' own accesses stay as they are.
3. **Runtime**: one new operation, `js.object.finds-built-in(object, key)` (`built-in-key-bodies.ts`), walks the chain
   as [[Get]] does. A realm function is known by its entry; the realm's other objects get the brand `builtIn`, only in a
   program that asks.
4. **Proxies**: `get-stored` and `set-stored`, two shared object operations next to `get` and `set`, with the same
   bodies (`proxyGet`, `proxySet`), which take `guarded`. `super[key]` calls them too.
5. **Types**: the object flow takes a key it knows for one that finds a built-in, so a guarded build proves types by
   `provenNumbers` alone.
6. Both backends share all of it. Without the option every module keeps its bytes.

Quality: no second copy of the member access or of a proxy's internal methods; what is guarded differs by one field and
one arm.

## Acceptance criteria

- [x] 57 programs, with hostile keys and with keys that must keep working, on both backends.
- [x] Byte-identical modules without the option.
- [x] The option is an error or takes effect, at every entry point.
- [x] Size, time and the effect on real packages are measured.

## Measurements

2026-12-25, this branch on `28c6ba0ef8`, 4-core cloud container, Node 22. Best of six runs, one read each:

| `o[key]`                      | standalone, off → on | linear, off → on |
| ----------------------------- | -------------------- | ---------------- |
| own property                  | 33 → 41 ns           | 29 → 39 ns       |
| word count (per word)         | 125 → 169 ns         | 102 → 131 ns     |
| array index                   | 14 → 14 ns           | 16 → 16 ns       |
| inherited property            | 202 → 67 ns          | 161 → 91 ns      |
| nothing there                 | 350 → 50 ns          | 261 → 50 ns      |
| `for (k in o) … o[k]`         | 480 → 519 ns         | 509 → 567 ns     |

Size: 0.3 to 1 % smaller, because the guard replaces the check for built-ins that the module left out. A first version
was 43 to 89 kB larger: its store of `__proto__` went through the general [[Set]], which holds every built-in.

The npm corpus (`scripts/npm-corpus`, 134 packages with 262 sample calls): 187 calls give Node's answer without the
guard, 186 with it. The one lost call picks a method of a string by a computed name, which the guard stops on purpose.

## Review

A review with fresh context ran about 200 programs. No key from outside reached a prototype, a built-in or `Function`. It
found that calls and optional chains lowered their key past `guardedKey` (a method named by a module constant was not
found, a `let` text not guarded), that `o[NAME] ??= v` lost the constant, that `constructor` and `prototype` as names of
the program's own methods were lost, that data could replace a function's `prototype`, and that `guardKeys: 1` was left out
in silence. All are fixed and tested; the rest is under Limits.

## Next

Frozen built-ins (a program cannot change what it names either), then a list of the globals that a package is given;
both also per package.
