---
id: 8266
title: "Read and call members of primitive receivers, and throw Booleans, on the Prepared path"
status: done
created: 2026-12-21
updated: 2026-12-21
completed: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7557, 7561, 7007]
assignee: "ttraenkler/claude-es5"
---

# Primitive receivers and thrown Booleans on the Prepared path

ES5 test262 files that read or call a member of a primitive (`true.toString()`, `idx.toString()`, `1..toFixed(5)`,
`"abc"["charAt"](0)`, `hex[n & 0xf]`, `(5).x`) or of an open-carrier object (`{}.toString()`, `s1.toString()`) are
refused at compile time on the Prepared whole-program path: "method call .toString(...) on f64 not in slice 4",
"property access .x on f64 is not in slice 2", "element access on string with index … not in slice 12". A typed
Boolean throw (`throw true`) is refused with "throw val not in slice 9".

The specification reads such a member with GetV (§7.3.3): ToObject's wrapper, whose own keys are only a string's
indices and `length`, so the read is the wrapper prototype's. The Prepared legalization already implements exactly that
for a primitive held in the dynamic carrier (`primitiveRead`, #7561), including the run-time abort for a built-in the
realm does not model and the compile-time refusal where the program holds no wrapper prototype. What was missing is the
front end putting a typed primitive receiver into the carrier.

## Implementation Plan

Measured before the change, on origin/main 9321ba6ac1 with test262 b363f29d3c (my run, 2026-12-21, label
`base-targets`): 0 of the 22 files of clusters C-prim-receiver (19) and C-throw-prim (3) pass (21 compile errors with
the refusals above, `harness/decimalToHexString.js` fails on the element-access abort).

Where the change lives:

- `src/ir/functions/function-object-lowering.ts`, next to the existing carrier-route predicate
  `usesCarrierMethodCall`:
  - `primitiveReceiver` (new, private): a string, number or Boolean receiver by its static type.
  - `primitiveRealmMethodCall` asks it for every method name, not only the realm's native string algorithms. A
    built-in the realm does not model still ends at the legalization's abort, as it does for a dynamic receiver today.
  - `usesCarrierMethodCall` also takes a raw externref receiver (an open-carrier object), through the same dynamic call
    protocol an element-access call (`s1["toString"]()`) already uses.
  - `usesCarrierMemberRead` (new) is the read sibling: a raw externref, or on the Prepared lane a primitive.
- `src/ir/from-ast.ts`: the property-read arm and the element-read gate ask `usesCarrierMemberRead` instead of
  `isRawExternrefReceiver`, and box the receiver with the existing `memberCarrier`, which refuses by name a value the
  carrier has no box for (a value `void x`, an i32 that is not a Boolean). The throw arm lets `boundaryBox` box a
  Boolean, as it already does for an ordinary object's member (`js.boolean.box`, a kind the legalization knows).

Reused, not duplicated: `lowerDynamicMemberCall`, `memberCarrier`, `dynamicNamedPropertyRead`, `boundaryBox`, and the
legalization's GetV. Because the planners (`dynamicLeaves.call` for `+` and mixed conditionals, `landsInCarrier` for
the dynamic flow rule) already ask `usesCarrierMethodCall` / `primitiveRealmMethodCall`, a primitive method call is the
carrier for lowering and planning alike.

Folded: the raw-externref read arm's own box and the string arm's separate non-`length` refusal (both now the shared
read), and `boundaryBox`'s `admitsBoolean` parameter (both callers admit a Boolean).

Acceptance:

- Code quality: from-ast.ts does not grow, nor do `lowerMethodCall` or `lowerPropertyAccess`; one predicate decides
  the carrier route for method calls and one for reads, both in one module; no new arm in from-ast.
- Correctness: the 22 files measured before and after; no pass → not-pass in the test262 directories they live in;
  Node agreement for thrown Booleans and primitive receivers (`tests/issue-8266-primitive-receivers.test.ts`); JS-host
  (gc) output byte-identical.

Out of scope: a program that holds no wrapper prototype (no sloppy `this`, no wrapper constructor) still refuses
`true.toString()` by name ("member read 'toString' of a boolean needs Boolean.prototype's properties"): reserving the
wrapper from a primitive member read is a census change in `source-plain-objects.ts`. Function-literal receivers
(`function(){}.toString()`, cluster C-fnproto) need Function.prototype's members.

## Results

All runs are mine, on 2026-12-21: test262 b363f29d3c, the IR path on the standalone target
(`TEST262_COMPILER_PATH=ir`), the local chunk runner with two compiler workers. Base is origin/main 9321ba6ac1;
after is the same base with this change.

| Set | Base | After |
| --- | --- | --- |
| The 22 target files (C-prim-receiver, C-throw-prim) | 0 pass (21 compile errors, 1 fail) | 18 pass |
| The 14 test262 directories they live in (865 files) | 707 pass | 727 pass |

- Neighbours: 20 files go from not-pass to pass and none from pass to not-pass. The after run was at load 15 on four
  cores, and 12 files that pass on base hit the 10 s / 30 s compile timeout there (RegExp `name`, harness
  `propertyhelper-*` / `verifyProperty-*`). A rerun of those 23 timeout files at load 9 passes all 12. Five of them,
  compiled directly from source with base and with after, give binaries of the same size in comparable time.
- The 4 targets still failing (`S11.8.{1,2,3,4}_A3.2_T1.2`) call `.toString()` on a function literal: "member read
  'toString' of a function needs Function.prototype's properties" (cluster C-fnproto, out of scope).
- JS-host (gc) output: 1,058 test262 files (the 865 neighbours plus String/Number/Boolean prototype method
  directories) compiled for the default target with the base and the after compiler bundle. All 1,033 binaries are
  byte-identical, and the 25 compile errors are the same.
- Node agreement: `tests/issue-8266-primitive-receivers.test.ts`. `tests/issue-7350-b3e-number-radix.test.ts` now
  checks that a typed-number receiver agrees with node where the program holds Number.prototype, and refuses by name
  where it does not.
- `tests/issue-7354-m-prototype-premise.test.ts`: the `(1).constructor` row refuses with the legalization's name
  instead of from-ast's. The global-object row was already red on main: since #8143 (PR #8247),
  `Object.getPrototypeOf(globalThis)` is the realm's `Object.prototype`, which ES5 §15.1 allows. It now checks that
  answer instead of a run-time abort.

