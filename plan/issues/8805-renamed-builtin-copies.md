---
id: 8805
title: "Prepared path: a built-in method reached through a copy under another name"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: medium
task_type: feature
area: ir
language_feature: builtins
goal: node-compatibility
sprint: current
related: [4376, 8142, 8455, 8547, 8551, 8575, 8663]
assignee: "ttraenkler/renamed"
---

# Copies of built-ins under another name

`primordials.js` of Deno and Node copies every built-in method in a loop: `copyPropsRenamed(Object, primordials, "Object")`
defines `primordials.ObjectFreeze` from the descriptor of `Object.freeze`. No source text spells `freeze`. The Prepared
path holds a built-in as callable only where the source spells its name (`ProgramObjects.methodValues`), so
`primordials.ObjectFreeze(x)` ended at the abort "call through a value of a built-in the realm cannot call".

## Implementation Plan

### Measurement

2026-12-23, main `00ae084be9`, Prepared path, standalone, unoptimised. A prototype held the first N of the 249 names of
`VALUE_BUILTIN_NAMES`, each where the program holds its family. CPU is that of one compile, memory the peak of the process.

Program 1 copies `Reflect`, `Math`, `JSON`, `Object`, `Array` and the two prototypes with Deno's helpers (median of 3; other
lanes ran on the box):

| Names held beside the spelled ones | Bytes | CPU | Peak memory |
|---|--:|--:|--:|
| none (main) | 274,223 | 5.0 s | 595 MB |
| 10 | 288,329 | 4.7 s | 615 MB |
| 33 | 325,531 | 6.8 s | 631 MB |
| 83 | 365,554 | 7.5 s | 693 MB |
| all 249 | 434,663 | 9.5 s | 770 MB |

| Program | Spelled (main) | All |
|---|---|---|
| Deno's copies of 33 constructors and 3 namespaces | 608,680 B, 9.4 s, 1.3 GB | 1,057,096 B, 17.9 s, 2.2 GB |
| the same with Promise | 640,777 B, 10.1 s, 1.5 GB | 1,196,318 B, 22.6 s, 2.1 GB |
| test262's `deepEqual.js` harness, which lists own keys and copies nothing | 628,127 B, 14.6 s, 1.1 GB | 1,442,999 B, 32.9 s, 2.0 GB |

The 7.9 GB reported earlier for "every method callable" did not come back on this main.

### Choice

- **Sharing is no lever any more.** Each held method already is one shared function (#8455, #8575), called from one ladder.
  What grows is that body, once per method, about 1.2 kB.
- **Holding all is not cheap enough.** It would double programs that run today and copy nothing: 2,999 test262 files list own
  keys themselves or through `deepEqual.js` or `temporalHelpers.js` (text search, not a run).
- **Chosen: hold what the source spells behind a prefix.** A use of a copy names it: `primordials.ObjectFreeze`,
  `const { ArrayPrototypeForEach } = primordials`, `"ArrayPrototypePush"`. This is the existing rule (a name the source
  spells is held), read one word further.
- **A miss is no wrong answer.** The function object is there with its identity, `name` and `length`; calling it is the abort
  by name.

### Target structure

- `src/ir/objects/renamed-builtin-names.ts` (new): `renamedBuiltinNames`, the methods that names of properties end in after
  their first word. It has its own walk, which runs only where the program lists own keys, so other programs pay nothing.
- `src/ir/objects/source-plain-objects.ts`: under `listsOwnKeys` each such name counts as a method read as a value. No new
  fact, rung, selector or shared function.
- Reuse: what a method's name implies was written inside the walk; it becomes `methodNameSurvey`, asked by both.
  The names are `VALUE_BUILTIN_NAMES`.

### Acceptance

- Correctness: copies of `Object`, `Reflect`, `Math`, `JSON`, `Array.prototype` and `Object.prototype` made with Deno's
  helpers verbatim, and with Node's descriptors, agree with Node wherever the method has an algorithm; any other aborts by
  name; a method the program replaced before the copy is the program's.
- Programs that do not list own keys are byte-identical, and so are test262 files that list them and rename nothing.
- Quality: no second list of names, no key-specific branch, `programObjects` holds no copied condition.

## Result

2026-12-23, base `00ae084be9`.

- Program 1 with six renamed uses: 274,223 to 290,355 B, CPU 6.7 to 6.8 s (one run each, one after the other). The 33 constructors: 608,680 to 631,129 B.
- `scripts/prepared-byte-identity.mts`, 805 programs: identical, also with main `29fe9122f9` merged.
- 41 test262 files that list own keys, with their harness: identical (4 of them refused on both sides). None of the 2,999
  files spells a method behind a prefix.
- **Refactor:** the conditions on a method's name moved from the walk of `programObjects` into `methodNameSurvey`, the test
  of an iteration kind into `isIterationKind`; both are asked twice and written once.

- **What it costs a program that copies nothing:** one that lists own keys and reads a member, or spells a word as a string,
  that ends in a method's name holds that method (`r.currentValues`, with `Reflect.ownKeys`: about 10 to 25 kB unoptimised).
  A key that an object literal only defines (`{ maxKeys: 3 }`) counts for nothing.

Still an abort by name:

- A copy under a computed name (`primordials[k]`), or behind a prefix without a capital (`$freeze`): test262's harness names
  its own functions so (`assert._toString`), and they would grow.
- Methods without an algorithm on this path, copied or not: `Object.assign`,
  `Object.entries`, `Array.prototype.flat` (PR 8549), some of `Math`, ….
- `ArrayPrototypeSymbolIterator` in a program that spells `Symbol.iterator` nowhere. Both primordials files spell it.
- `e instanceof TypeError` in a program that lists own keys: "an object's @@hasInstance" (PR 8588), as before.
- Copies from `Object.getOwnPropertyNames` instead of `Reflect.ownKeys`.

## Review

A fresh-context review (2026-12-23, 107 programs against main and node) found no wrong answer and no program that was right
on main and aborts here. It found that `String.fromCharCode` was missed, that keys an object literal defines were counted,
and that the cost above was not stated: all three are changed.
