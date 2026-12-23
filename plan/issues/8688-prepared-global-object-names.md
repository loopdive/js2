---
id: 8688
title: "Prepared path: the built-ins a program names on the global object (`this.decodeURI`)"
status: in-progress
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir, runtime
language_feature: global-object
goal: ir-full-coverage
sprint: current
related: [7609, 8045, 8143, 8414, 8551, 8547, 8662, 7354]
assignee: "ttraenkler/claude-es5"
# 2026-12-23: the catalog's import, row list and selector list, five lines (the rows are in
# `realm-global-functions.ts`); the front end's one line hands the names to the startup plan.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  - src/ir/prepared-program/program-source.ts
---

# The built-ins a program names on the global object

ES5 residue cluster `C-globalobj`. The realm's global object stores `NaN`, `Infinity`, `undefined` and, where held,
`Function` and `JSON`. Any other built-in read off it aborts in `builtins:unmodelled:%GlobalObject%`:

```js
var global = this;
Object.getOwnPropertyDescriptor(global, "decodeURI").value === global.decodeURI; // abort
this.Object === Object; // abort
```

## Implementation Plan

### Measurements

Verdicts of 2026-12-22 (`combo/res.json`, main plus the ES5 lanes' waiting PRs): 18 ES5 files stop in this abort. The
whole corpus has 284 (full IR run of 2026-12-21).

| Files | Need |
| --- | --- |
| `getOwnPropertyDescriptor/15.2.3.3-4-{4..11}`, `annexB/built-ins/{escape,unescape}/prop-desc` | the function globals as values |
| `property-accessors/S11.2.1_A4_T1` | those and seven constructors, `Math` |
| `Object/S15.2_A1` | `this.Object` |
| `getOwnPropertyNames/15.2.3.4-4-1` | the own names of the global object |
| `harness/{verifyProperty,propertyhelper-verifyconfigurable}-configurable-object` | a live `Object` binding: out of scope |
| `defineProperties/15.2.3.7-2-18` | values of the Script's function declarations as properties: out of scope |
| `statements/try/12.14-13` | a write that creates a property through a sloppy function's `this` |
| `harness/assert-throws-same-realm` | a second realm (#8662): out of scope |

### Target structure

A name the program spells is held on demand. PR 8599 (#8551, open) holds every name for `globalThis[name]`; this issue uses its
shape (a list of the global object's name properties, filtered here by name), so the two merge into one list.

- **`src/ir/realm/global-name-reads.ts`** (new): which globals the source names on the global object, and which of
  them it also reads bare. A constructor or namespace counts only where a member read spells it (`g.Array`), because
  the prototype analysis (`intrinsic-prototype-writes.ts`) sees that spelling and not a string argument; a function
  global also where a string spells it (`verifyProperty(this, "escape")`).
- **`src/ir/realm/uncalled-member-functions.ts`** (new): a function stored under a property name nothing else spells. A
  read in it is not worth holding: the test262 host object names 24 built-ins in its `createRealm`, which most files never
  call. It is no reachability proof; where a computed key reaches the code, its read aborts as before.
- **`src/ir/objects/source-plain-objects.ts`**: such a member read is a read of the built-in as a value (`realmRead`),
  so the families follow from the code that serves `var A = Array`.
- **`IrModuleInitPlan`** carries both lists next to `createdProperties`; `native-realm-requirements.ts` derives the held
  rows and the properties from it.
- **`src/runtime/contracts/realm-global-functions.ts`** (new): a catalog row per function global, among them the two
  `Number` holds too (#8547 had those). They have no algorithm yet: a call through a value aborts.
- **Writes**: the front end reads a bare `Array` without asking the global object. `beforeEffectiveWrite`, the step before
  every define, [[Set]] and delete, aborts where one would replace a stored built-in that the program also reads bare.
- **Own names**: the enumeration (#8045) already lists every key; `Object.getOwnPropertyNames` reads it.

#8662 needs the same: `other.Array` is then a named read of the other realm's object.

### Acceptance criteria

- Correctness: the files of the first five rows but the out-of-scope ones pass; no pass lost among 200 neighbours; each
  program agrees with node or stops at a named abort; a name the Script declares, and a computed key, keep aborting.
- Code quality: no second list of names, no arm in the legalization, one write guard; the ordinary pipeline's output is
  byte-identical.
