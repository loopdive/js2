---
id: 9262
title: "freezeBuiltIns: no code of a program can change what all its code shares"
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
language_feature: object-integrity
goal: npm-library-support
depends_on: [9190]
loc-budget-allow:
  # 2026-12-25: a documented public option that every entry point obeys, and its flag in the CLI.
  - src/index.ts
  - src/cli.ts
---

# #9262: `freezeBuiltIns`, built-ins that nothing changes

All code of a program shares the built-ins: whoever writes `Array.prototype.map` changes every module. The checker of
#9067 proves for many files that they do not, and `guardKeys` (#9190) keeps data from reaching a built-in by a computed
key. This option closes the case that is left: code that names the built-in, on purpose or by mistake.

## What it does

`compile(source, { freezeBuiltIns: true })`, `--freeze-built-ins`. It implies `ir`, so that no build leaves it out in
silence.

| Code                                                              | With `freezeBuiltIns`                          |
| ----------------------------------------------------------------- | ---------------------------------------------- |
| `Array.prototype.x = 1`, `Math.floor = f`, `delete …`, `define…`  | fails as on a frozen object                    |
| `Object.setPrototypeOf(Array.prototype, o)`                       | fails as on a frozen object                    |
| `Object.isFrozen(Array.prototype)`, `Object.freeze(Object.prototype)` | `true`, no effect                          |
| `o.toString = f`, `this.name = "E"` in a subclass of Error        | works: an own property of the object           |
| `globalThis.mine = 1`                                             | works                                          |
| `globalThis.Map = 1`                                              | fails                                          |

The fourth row is where it is not `Object.freeze`: by the language, a read-only property of a prototype keeps every
object below from getting its own by assignment, and many programs assign `toString`, `constructor` or `name`. The
property is marked (`frozenBuiltIn`): its own object refuses the write, another Receiver takes the value.

### Limits

- The global object takes new globals, so it also takes another prototype (`Object.setPrototypeOf(globalThis, o)`),
  which adds or hides inherited names.
- A timer object gets no own property of a timer method's name (`timer.unref = f`): its library freezes with plain
  `Object.freeze`, which leaves no mark.
- `Object.isFrozen` of a *proxy* of a built-in whose keys the realm does not all hold is a "Not supported" error: the
  proxy asks for the own keys, which the flags cannot answer. Without the option it finds an extensible object first.
- Frozen is what the language made. What modules share otherwise (exports, globals of the program) is not.
- It holds for a whole program, not for one package of it.

## Implementation Plan

- **One step at startup.** `js.object.freeze-built-ins` runs in the prologue of the program's first own initializer,
  after the realm libraries, which define built-ins themselves (`startup-prologues.ts`, `module-init-chunk-lowering.ts`).
- **Real attributes.** The step (`frozen-built-ins-body.ts`) walks every object and function the realm holds, clears `writable` and `configurable` of the stored entries and sets the object's integrity flags. The
  routes that write obey them already: [[Set]], define, delete, `Reflect`, `Object.assign`, proxies, array methods.
- **OrdinarySet** has two implementations, and each needs the exception for an inherited property.
  The one in the runtime asks `writable` of an own property as before, and `writable | frozenBuiltIn` of an inherited
  one, with the same function (`refuseUnlessWritable`). Its fast proof of an absent key skips frozen prototypes as plain
  ones.
  The one for a Receiver that is not the object (`dynamic-ordinary-set.ts`: `Reflect.set`, proxies, `super.x = v`) sees
  a descriptor, which has no mark, so it asks `js.object.may-override` where the descriptor is not writable.
- **Libraries.** The timers, the printing `console` and the web classes are JavaScript of the compiler's. With the option
  their texts end with a step that freezes their globals and all these lead to (`withLibrarySources`); what no global
  leads to, as the class of the timers, is in `SourceSupply.inner`.
- **Integrity questions** answer for a frozen built-in from its flags, also where the realm does not know all own keys.
- **Reused:** the prologue and its rule for a source without code, `scanLivePropertyEntries`, `argumentVectorEach`. The
  tests for a run-time guard at the API's entries become one (`guardOf` in `src/index.ts`).
- **Quality criterion:** one module for the step, no branch at a write site of the program, and byte-identical output
  without the option.

## Result

Measured on 2026-12-25 on this branch, against the same tree without the option.

- **Programs.** 30 ways to change a built-in fail with a TypeError on both backends, and 19 bodies that give their own
  objects a built-in's name answer the same with and without it (`tests/issue-9262-freeze-built-ins.test.ts`).
- **Packages.** Of the npm corpus' sample calls, 187 work without the option and the same 187 with it (134 packages,
  standalone).
- **Size.** 60 to 600 bytes more, for programs of 4 kB to 1 MB; on Linear up to 2.2 kB where the program has no other
  use of the realm's arguments. A program with timers: 2.2 kB more, of 413 kB.
- **Speed.** Creating objects with new properties: 2 to 8 % slower. Array methods, strings and calls: within the noise.
