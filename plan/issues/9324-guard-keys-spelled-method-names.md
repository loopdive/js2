---
id: 9324
title: "guardKeys: a method name that every call of a function spells is spelled"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: property-access
goal: npm-library-support
depends_on: [9190]
---

# #9324: `guardKeys` and the method names that a program passes

`guardKeys` (#9190) lets a computed key find a built-in only where the source spells the key: a text in the brackets, or
a `const` with one. Libraries also spell it one step away:

```js
function changeFirst(method) {
  return (text) => text.charAt(0)[method]() + text.slice(1);
}
const upperFirst = changeFirst("toUpperCase");
const lowerFirst = changeFirst("toLowerCase");
```

`method` is one of two texts of the program. No data can name it, yet the guard refused it.

## The rule

In a called method `object[key](…)`, `key` is spelled too where it is a parameter that only ever holds texts of the
source:

- the function is a declaration without `export`, in a module or inside another function;
- each use of its name is a direct call, with a text in the parameter's place and no spread before it;
- the parameter has no default, nothing writes it or binds its name again in the function, and the function names no
  `arguments`;
- the file has no `with` and no direct `eval`.

One use that breaks the rule leaves the whole parameter guarded. The guard's promise stays as it was: a key from outside
finds only what the program stored. Only a called method counts, so that a function `get(object, key)` keeps one access.

## Implementation Plan

- **Recognition** (`ir/analysis/object-flow/passed-names.ts`), next to `keys.ts`, whose `spelledKey` becomes
  `spelledKeys` and answers every text. The checker of #9067 and the compiler ask that one function, as before, so what
  the one counts on the other does.
- **Lowering** (`guardedMemberRead`, `ir/dynamic/guarded-keys.ts`): one name is a constant key, as for a `const`. For
  several the read compares the key with each name but the last and reads by the constant one. No access reads by a key
  that is not constant without the guard, and neither the legalization nor the runtime changes.
- **Quality criterion:** no flag on an instruction and no second notion of a spelled key.

## Acceptance criteria

- [x] Programs that pass names work, on both backends; each way to bring in another key stays guarded.
- [x] Byte-identical modules without the option.
- [x] The npm corpus loses no call with the option.
