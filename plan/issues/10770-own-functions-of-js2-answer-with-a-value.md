---
id: 10770
title: "Structs: what js2's own functions answer with counts as a value"
status: done
completed: 2026-12-31
sprint: current
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
goal: npm-library-support
related: [9115, 9698, 10245]
---

# #10770 — js2's own functions answer with a value

## Problem

Since #9698 (PR 10479) this program traps with `illegal cast` (WasmGC) or `unreachable` (linear memory):

```js
import vm from "node:vm";
export function run() {
  const context = vm.createContext(vm.constants.DONT_CONTEXTIFY);
  return !vm.isContext(context) || vm.isContext({}) ? 1 : 2;
}
```

js2's part of Node calls functions that nothing in the source declares, here `__js2wasm_create_realm`
(`private-entries.ts`). The flow analysis took such a name for a missing one (#9115): where the file is the whole
program, reading it throws, so the call has no value. The parameter of `isContext` then held only `{}` and got its
struct type. The rule is older than #9698; the structs are the first to rely on it.

## Implementation Plan

- `Names.isMissing` (`object-flow/names.ts`) is the one place that decides whether a name is missing. A name that js2
  itself made (`isPrivateName`, `eval/written-names.ts`, which already answers this for three other callers) is not:
  its value is unknown, and so is what a call of it answers with. Its arguments count as handed out.
- Code quality: the existing predicate, no list of entries and no special case for the realm.

## Result

`tests/issue-10770-own-names-have-values.test.ts`, on both backends: the program above, and the entry that gives the
parent of a class. All four rows fail on main. `tests/issue-10245-vm-contexts.test.ts` passes again.
