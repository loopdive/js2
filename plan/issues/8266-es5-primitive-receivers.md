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
related: [7354, 7557, 7561, 7007, 8143]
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
  - `primitiveReceiverType` (new, private): a string, number or Boolean receiver by the oracle's static type
    (`staticJsTypeOf`), for the method-name filter below and the number-format branch alike.
  - `primitiveRealmMethodCall` asks it for every method name, not only the realm's native string algorithms. A
    built-in the realm does not model still ends at the legalization's abort, as it does for a dynamic receiver today.
  - `usesCarrierMethodCall` also takes a raw externref receiver (an open-carrier object), through the same dynamic call
    protocol an element-access call (`s1["toString"]()`) already uses.
  - `usesCarrierMemberRead` (new) is the read sibling. Both ask one private classifier, `boxesReceiverOntoCarrier`: a
    raw externref on every lane (the read has boxed it since #7106 S1c, so the JS-host output stays as it was), or on
    the Prepared lane a primitive the access admits (every name for a read, `primitiveRealmMethodCall` for a call).
- `src/ir/from-ast.ts`: the property-read arm and the element-read gate ask `usesCarrierMemberRead` instead of
  `isRawExternrefReceiver`, and box the receiver with the existing `memberCarrier`, which refuses by name (role
  "member receiver") a value the carrier has no box for (a value `void x`, an i32 that is not a Boolean). The throw arm lets `boundaryBox` box a
  Boolean, as it already does for an ordinary object's member (`js.boolean.box`, a kind the legalization knows).

Reused, not duplicated: `lowerDynamicMemberCall`, `memberCarrier`, `dynamicNamedPropertyRead`, `boundaryBox`, and the
legalization's GetV. The planners (`dynamicLeaves.call` for `+` and mixed conditionals, `landsInCarrier` for the
dynamic flow rule) ask `primitiveRealmMethodCall`, so a primitive's METHOD CALL is the carrier for lowering and planning
alike. They plan from source types only: a raw externref, closure or dynamic receiver is known once lowered, and a
primitive's member READ is the carrier only in the lowering. Planning has not modelled a raw externref's read as the
carrier since #7106 S1c either. The lowering reads each operand's lowered type, so the disagreement changes no answer
(probes below); aligning planning with it is a follow-up (below).

Folded: the raw-externref read arm's own box and the string arm's separate non-`length` refusal (both now the shared
read), and `boundaryBox`'s `admitsBoolean` parameter (both callers admit a Boolean).

Acceptance:

- Code quality: from-ast.ts does not grow, nor do `lowerMethodCall` or `lowerPropertyAccess`; one predicate decides
  the carrier route for method calls and one for reads, both in one module; no new arm in from-ast.
- Correctness: the 22 files measured before and after; no pass → not-pass in the test262 directories they live in;
  Node agreement for thrown Booleans and primitive receivers (`tests/issue-8266-primitive-receivers.test.ts`); JS-host
  (gc) output byte-identical.

`landsInCarrier` widens with the method-name filter: a value that may be dynamic, passed to any method of a primitive,
no longer refuses as "a dynamic value flows into … without a conversion". It only exempts such a flow from that
refusal; it chooses no binding's home. The call protocol takes every argument as the dynamic value, so no unchecked
flow results.

Out of scope: a program that holds no wrapper prototype (no sloppy `this`, no wrapper constructor) still refuses
`true.toString()` by name ("member read 'toString' of a boolean needs Boolean.prototype's properties"): reserving the
wrapper from a primitive member read is a census change in `source-plain-objects.ts`. The same census reserves
String.prototype only for the native string method names, so a string method outside them (`localeCompare`,
`codePointAt`) now takes the carrier route but refuses by name where nothing else reserves the wrapper (compile error
before and after). Function-literal receivers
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

### Review (fresh-context reviewer, 2026-12-21)

- Semantics: 68 ES5 probes on the Prepared standalone path agree with node at the head; on a 289-file test262 sample
  (the reviewer's own Prepared runner) base 234 pass, head 253, 0 pass → not-pass; gc and ordinary standalone binaries
  of 72 files are byte-identical with base. After the fixes below and a merge of main 5c4eaaf2ff (my rerun): the same
  253 and the same verdict for every one of the 289 files and every probe, and the same 72 × 2 binaries.
- Quality fixes: one classifier for the read and the call route; `usesCarrierMethodCall` takes the lowered receiver
  type (no optional parameter), and `dynamicLeaves.call` asks `primitiveRealmMethodCall`; the oracle answers the
  primitive test for both branches of `primitiveRealmMethodCall`; `memberCarrier` refuses as "member receiver".
- Probes on the planning gap, all agreeing with node at the head: `"a" + (5).x`, `"a" + s.x`, `"a" + (5).f()`,
  `"a" + e.m` and `"a" + e.f()` on a catch binding (each with a value whose `valueOf` and `toString` differ), and
  `c ? e.f() : "z"`, `c ? (5).x : "z"`.
- The globalThis row of `tests/issue-7354-m-prototype-premise.test.ts` belongs to #8143 (done, PR #8247), which left
  it red. This change must edit that file for its `(1).constructor` row, and the pre-push hook runs every changed root
  test file, so the row is fixed here.

### Merges with main (2026-12-22)

- With #8294 (main 3b72c19bb3): its `exec`/`test` arm in `primitiveRealmMethodCall` is dropped, because the filter it
  extended is gone here. Every method name of a primitive takes the carrier route, so `tests/issue-8294-primitive-regexp-methods.test.ts`
  passes without it.
- With #8269 (main cf1d8e8887): `dynamicLeaves` keeps main's plan-based answer for a direct call and this change's
  primitive method call, both behind the one `prepared` lane test.
- Rerun on the merged state (label `d22-targets`): 18 of the 22 target files pass; the 4 others are the C-fnproto
  refusals above.
- With PR 8420 (main b8631823f1): no conflict. `check:import-cycles` counted `function-object-lowering.ts` as an eighth
  ir file with a value import of `checker/oracle.ts`. It now takes `checkerOracleOf` from `modules/module-bindings.ts`, whose
  re-export (#7439) is there for ir modules that hold only a checker. Behaviour is unchanged.
- With #8344 and #8383 (main e5731fa4c2): `usesCarrierMemberRead` also takes main's function objects. It, `usesCarrierMethodCall`
  and `boxesReceiverOntoCarrier` moved to `src/ir/dynamic/dynamic-member-keys.ts`: main's new import of
  `function-object-lowering.ts` there would otherwise close a module cycle.
- Regression of this change, found on the merged tree and fixed: `seq.toString()` in the certified native async family
  (`website/playground/examples/js/async.ts`) took the carrier route, so 7 of 22 tests of
  `tests/issue-3518-native-number-format-resources.test.ts` failed with "prepared concat operand is not a string"; main passes
  all 22. `usesCarrierMethodCall` now leaves a certified `toString` to that family.

- With main 6e0105ee74: no conflict. Review finding resolved: the element read asked "raw externref or function object"
  twice, once in `dynamicElementReceiver` and once in `usesCarrierMemberRead`. `boxesReceiverByType` in
  `dynamic-member-keys.ts` now states that test for the element, property and method-call routes and for the member store;
  `readsPrimitiveMember` is the primitive arm alone. They replace `boxesReceiverOntoCarrier` and `usesCarrierMemberRead`,
  named above. Behaviour is unchanged: 62 programs reading elements, properties and methods off
  primitives, function objects, raw externrefs and dynamic values (22 written, 40 test262 files) and 6 typed functions,
  compiled for the Prepared path, ordinary standalone and the default target, give the same 220 outputs before and after
  (209 binaries byte for byte, 11 refusals). Targets still 18 of 22.

### Follow-ups (not filed: the id allocator's open-PR scan was unavailable on 2026-12-21)

- Planning: let the carrier leaves (`producesCarrier`) see a receiver the lowering boxes onto the carrier (a raw
  externref, a primitive's member read, a closure's method call), so planning and lowering agree by construction.
- Census: reserve String.prototype from a method call on a string receiver, not from the native-name set
  (`source-plain-objects.ts`), together with the Boolean and Number wrappers named above.
