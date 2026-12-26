---
id: 7650
title: "IR off reads a shadowed script binding and drops a .call receiver, while IR off + trackIrOutcomes answers correctly"
status: done
completed: 2026-12-25
sprint: Backlog
created: 2026-11-28
updated: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
goal: core-semantics
related: [7622]
---

# #7650 — two exact lookups answer only when the Program ABI session exists

## Problem

On main, two exact lookups work only when the Program ABI session exists. Main
builds the session when `experimentalIR` or `trackIrOutcomes` is set. So with IR
off, the diagnostic flag `trackIrOutcomes` changes the answer: IR off gives the
wrong answer, and IR off + `trackIrOutcomes` gives the right one. This is the
same bug class as #7622.

#7622 keeps IR-off output byte-identical to main, so it gates both lookups on
`ctx.irEnabled` (`CodegenOptions.experimentalIR`). After #7622, IR off +
`trackIrOutcomes` gives the IR-off (wrong) answer too. This issue fixes the
IR-off answer and removes those two gates.

### 1. A script `let` that shadows a lib ambient: `compileExactAmbientShadowedModuleBinding` (#2176)

- Reader: `src/codegen/expressions/identifiers.ts`,
  `compileExactAmbientShadowedModuleBinding`, which reads
  `ctx.programAbiGlobals?.moduleBinding(declaration)`.
- In script mode, TypeScript resolves `let length = "outer"` to lib's ambient
  `length`. Without the session, the exact read falls through to
  `tryEmitAmbientRegistryCollisionRead`, which reads `globalThis.length`.
- test262 files:
  - `test/language/statements/class/dstr/meth-static-dflt-ary-ptrn-rest-obj-prop-id.js`
  - `test/language/statements/class/dstr/private-gen-meth-dflt-ary-ptrn-rest-obj-prop-id.js`
- Measured on 2026-11-28, origin/main `4aa8ea4c46`, gc and standalone the same.
  Each file is run with `assert.js` + `sta.js` prepended:

  | lane | answer |
  | --- | --- |
  | IR off | throws (the `assert.sameValue(length, "outer", …)` assertion) |
  | IR off + `trackIrOutcomes` | pass |
  | IR on | pass |

- Deleting only that one assertion makes IR off pass. The wrong read is the
  only failure.
- The byte diff also moves the creation order of the function-value wrappers.
  The global read materializes the native `globalThis` seed (and its builtin
  closures) before the module-init prologue.

### 2. A named function called through `.call`: `declarationOwnsHandle` (#3796)

- Reader: `src/codegen/named-this-call.ts`, `declarationOwnsHandle`, which reads
  `ctx.programAbiSourceCallables.identityContext`.
- Without the identity context, the receiver-installing trampoline is not
  admitted, so `fn.call(thisArg, …)` drops `thisArg`.
- Repro (script):

  ```js
  function f() { return this.v; }
  var o = { v: 7 };
  if (f.call(o) !== 7) throw new TypeError("lost receiver");
  ```

  Measured on 2026-11-28, origin/main `4aa8ea4c46`, gc and standalone the same:

  | lane | answer |
  | --- | --- |
  | IR off | throws |
  | IR off + `trackIrOutcomes` | pass |
  | IR on | pass |

- The runtime-eval interpreter (`buildRuntimeEvalProviderSource()`, compiled
  with IR off) hits the same code. Acorn's `finishNodeAt.call(this, …)` gains the
  trampoline `__named_this_call_finishNodeAt_214` (+174 bytes) once the lookup
  answers.

## Acceptance criteria

- Both repros answer like node with IR off, with and without `trackIrOutcomes`.
- The `ctx.irEnabled` gates on both readers are removed. Since #7622 the
  identity context and the source-callable registry exist in every compile, so
  #3796 needs no session. The #2176 read needs an exact module binding that
  does not depend on a Program ABI session; IR off does not build one.
- An IR-off byte diff of the #7622 corpora lists only programs that use one of
  the two shapes. The diff includes the runtime-eval interpreter.
- No equivalence-gate regression, and no standalone test262 regression.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, its repro `tests/fixtures/closed-issue-repros/7650.js` agrees with Node on standalone (`tests/issue-9516-closed-issue-repros-1.test.ts`); 3 of the 3 test262 files it names pass in the standalone baseline of 2026-12-25.
