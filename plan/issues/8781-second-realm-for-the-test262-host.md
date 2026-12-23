---
id: 8781
title: "A second realm on standalone: `$262.createRealm` starts a second copy of the kernel"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: l
feasibility: hard
task_type: feature
area: ir
language_feature: cross-realm
goal: ir-full-coverage
sprint: current
parent: 8732
related: [4274, 6657, 8710]
---

# A second realm on standalone

## Problem

`$262.createRealm()` gives a test a second set of the built-in objects. Today the harness prelude (`scripts/test262-fyi-runtime.js`) has a
stand-in: an object that hands out the same built-ins, with only the seven Error constructors of its own. 193 files of ES5 to ES2026 (without
`staging/` and Annex B) call it, two of them in ES2026. On main 83115f319d (2026-12-23, IR path,
standalone) none of the 183 that run passes (the other 10 are `intl402`, which the runner leaves out): 170 end at the named stop for a global that the
stand-in's realm does not store, 5 throw, 7 do not compile, 1 stops in `callVector`.

Issue 4274 is the same subject for all backends, from the time before the Prepared path: it puts a realm carrier into every operation. This issue
is the Prepared path on standalone only.

## Implementation Plan

**The way.** A program that names `$262.createRealm` gets the realm's kernel twice in one module. `createRealm` runs the start of the second copy
and returns its global object. Functions, prototypes and the global object of the copy are its own, no host takes part, and the module has no import.
This removes the reason why issue 6657 closed the subject.

**How the copy is made: two candidates, the experiment decides.**

- *A pass over the finished module (tried first).* When all bodies are filled, it copies every function that reaches a global of the realm, directly
  or through a call, and gives the copies new globals. All other functions, all types and the agent's globals stay one. No reservation and no body of
  the kernel knows of a second realm.
- *A second key.* Every resource of the kernel is reserved under a key built from one (`key: "native-realm"`,
  `src/ir/program/native-realm-requirements.ts`). `reserveKernelResources` (`src/backend/wasmgc/program/native-realm.ts`) would run twice, with
  the packs of the agent handed in the second time. It reserves types, functions and globals together, so each family's pack would have to be split.

**What stays one,** since it belongs to the agent and not to the realm:

| One per module | Where it is made |
|---|---|
| exception tag, `__undefined`, interned `true` and `false` | `plan.exceptionTag`, `native-values.ts`, `native-booleans.ts` |
| well-known symbols, table of `Symbol.for`, counter of symbol ids | `native-symbol-carrier.ts`, `native-realm-symbols.ts` |
| registers of a call: `this`, argument count, extra arguments, `new.target` | `native-invocation.ts` |
| job queue of promises | `native-realm-promises.ts` |

**What the compiler must add besides:**

- The copy holds the whole realm (`wholeRuntime` of issue 8710), and its global object stores every global as a property: the first realm's code
  reads it like any object and does not know the copy's table of keys (issue 8718).
- `createRealm` in the prelude calls a private name that the compiler knows, as `evalScript` does with `__js2wasm_global_script_eval`.
- The number of copies is fixed at compile time: the number of calls in the text, at most four in the 193 files. One call more at run time ends at a
  named stop.
- A function must know its realm (GetFunctionRealm): one more field in the function's state, only in such a program. The places that fall back to
  an intrinsic prototype (GetPrototypeFromConstructor) and ArraySpeciesCreate ask it.

### Steps and what each could reach

By a search in the text of the 193 files; a file may need something else as well.

| Step | Needs | Files |
|---|---|---|
| 1. Second copy | only built-ins of the other realm: Proxy, Symbol, RegExp, detached buffers, both ES2026 files | 81 |
| 2. Realm of a function | `Reflect.construct(X, [], new other.Function())` 67, Array species 10 | 77 |
| 3. Code in the other realm | `other.eval(text)` 24, `other.Function(text)` 7, `evalScript(text)` 1 | 32 |
| not here | `ShadowRealm` | 3 |

No file calls `createRealm` on the realm it got; 16 make two to four realms. Step 3 waits for issue 7487's answer for `Function(text)`.

**First an experiment for step 1,** without a pull request: the two `Error/isError/*-other-realm` files, then the 81. It reports size and compile time
of one file with one and with two kernels, how many of the 81 pass, and what in the code assumes one kernel. If neither candidate works without a second
version of a body, it stops there.

### Another way: a second instance, made by the test runner

The runner makes a second instance of the same module and hands its global object over. Both instances have the same types, so each recognises the
other's objects, but `catch` works across them only with a shared tag (both tried on 2026-12-23 in Node 22 with small modules). Everything in the
table above becomes an import of the second instance, and `createRealm` a host function. That needs an exception from "standalone has no host" in the runner's
check for imports (`standaloneHostImportError`, `tests/test262-runner.ts`) and a proof that a user's module never has these imports. It saves the second
copy in the module. Not chosen, because the first way touches no rule.

### Acceptance

- Step 1: its files run before and after, each verdict that changes listed; no other test262 file changes.
- No module has an import for this. A program without `createRealm` has the same bytes as before (`scripts/prepared-byte-identity.mts`).
- Code quality: one list of the agent's globals; no body of the kernel exists in a version for one and a version for two realms.

## State of the experiment (stopped on 2026-12-23)

Stopped because open work lands first, not because of a finding. Run on main 83115f319d with the changes of issues 8718 and 8663 merged in. The code is
kept for reading in `plan/log/8781-second-realm-20261223/`: a pass of about 240 lines, five marks at reservations, and shortcuts in
`source-plain-objects.ts` and `builtin-prototype-keys.ts`.

**The pass over the finished module works.** `Error/isError/errors-other-realm.js` passes. `non-error-objects-other-realm.js` gets as far as
`new other.Function('')`, which is step 3. Of the 81 files of step 1, 56 pass; on main none does.

| `errors-other-realm.js` | One kernel | Two kernels |
|---|---|---|
| Module, bytes | 336,621 | 535,397 (+59 %) |

The compile time was taken once per side and differs by less than the noise, so it is not measured.

**How the pass works.** A global of the realm is marked where it is reserved (`perRealm`: the realm, its state, `realm-ready`, `%Object.prototype%`, each
built-in's object, the table of the global object's keys). The pass copies every function that reaches a marked global, directly or through a call, as
far as the code reaches it from the private function that `createRealm` calls. Instruction lists are copied once per function, and each copied
function that is used as a value is declared again.

**What assumes one kernel,** the real cost:

| Place | What it needs |
|---|---|
| `match` (which built-in is this object?), `unmodelled` | Ask every realm that has started |
| `__realm_builtin_caller`, `__construct:N` | Find the realm of the function and call that realm's copy |
| What a program holds | The other realm's code reaches this realm's built-ins as values (an array iterator's `next`), so a program with two realms holds all of them |
| `Proxy` | Is no constructor that can be used as a value: `new other.Proxy(…)` |

**Why the other 25 files stop:**

| Files | Reason |
|---|---|
| 8 | TypedArrays: 6 with BigInt elements, 2 for an operation that is not modelled (define or get an own property) |
| 5 | `Proxy.revocable` is missing |
| 4 | Proxies: `[[Set]]` without a trap (2), the call of a proxy (2) |
| 2 | `stack` of an Error, getter and setter |
| 2 | BigInt objects |
| 3 | One each: `Proxy/setPrototypeOf/trap-is-not-callable` (a built-in the realm cannot call), `RegExp.escape`, `other.parseInt` as an argument |

The last one, `harness/asyncHelpers-throwsAsync-same-realm.js`, does not compile: a closure without a return type, which has nothing to do with realms.

**Not done yet:**

- A check that fails when a new global of the runtime has no mark. Idea: `reserveGlobal` requires the answer, realm or module.
- A proof that programs without `createRealm` keep their bytes. The pass did not run for them.
- Element segments and the start function: whether the pass must rewrite them was not looked at.
- Not run: the prototype of a user's function seen from the other realm, `this` of a sloppy callback, three realms in one program.
