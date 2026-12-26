---
id: 5318
title: "ES2015 standalone class — r4: computed accessor names, definition semantics, restricted ids, subclass residue"
status: ready
sprint: current
created: 2026-09-04
updated: 2026-12-25
priority: high
horizon: l
feasibility: medium
model: opus
reasoning_effort: medium
task_type: conformance
area: codegen
language_feature: class
es_edition: ES2015
goal: standalone-mode
requested_by: claude.ai@loopdive.com/fable-es6
related: [5195, 5576, 5309, 5312, 4447, 3371, 4444]
loc-budget-allow:
  # 2026-09-04 r4 plan: computed accessor keys join the runtime-keyed member
  # collection; definition-time property attributes and the restricted-id /
  # this-before-super checks are new arms in the class lowering.
  - src/codegen/class-dynamic-keys.ts
  - src/codegen/class-bodies.ts
  - src/codegen/class-static-metadata.ts
  - src/codegen/class-heritage-check.ts
  - src/codegen/expressions/new-super.ts
  - src/codegen/declarations.ts
  - src/codegen/index.ts
  # 2026-09-06 r5 review round 2 (F1/F2): members that FOLLOW an evaluated-key
  # accessor install must DEFINE, not [[Set]] (§13.2.5.5
  # CreateDataPropertyOrThrow). +9 lines in literals.ts for the one-time
  # `__defineProperty_value` reach and the per-member `storeMember(i)` router;
  # the store itself lives in the objlit-dynamic-accessors.ts subsystem module.
  # 2026-09-05 r5 step 2: object-literal accessors whose ComputedPropertyName is
  # only known at evaluation time. The install itself was put in a NEW subsystem
  # module (src/codegen/objlit-dynamic-accessors.ts), which is what the gate
  # asks for; what remains in literals.ts is the call site plus generalizing the
  # two capture scans (#2128 / #3051) from paired accessors to every accessor in
  # the literal, so a dynamic half's captured locals share the same ref cells as
  # its siblings. Measured +25 LOC after the extraction (was +77 before it).
  # 2026-09-06 r5 review round 3: the §B.3.1 `__proto__` exemption from the
  # define route (2 lines + rationale) and the define-flavoured spread copy call
  # site (~35 lines: helper resolution + the scratch-object merge). The copy
  # emitter itself lives in objlit-dynamic-accessors.ts.
  - src/codegen/literals.ts
  # 2026-09-06 r5 review round 3: restated here so the grant is not STRANDED.
  # The +32/-5 in this file arrives with the integration branch this round-3 fix
  # branches from; CI diffs the MERGE PREVIEW against origin/main, so the
  # allowance has to live in a file THIS change-set touches.
  - src/codegen/expressions/calls-closures.ts
func-budget-allow:
  # 2026-09-06 r5 review round 2 (F1/F2): the same function gains the
  # define-vs-[[Set]] router for members after an evaluated-key accessor.
  # 2026-09-05 r5 step 2, same change: +20 lines in the accessor walk of
  # compileObjectLiteralWithAccessors — the `propName === undefined` arm that
  # delegates to objlit-dynamic-accessors.ts, and the flattened capture scans.
  - src/codegen/literals.ts::compileObjectLiteralWithAccessors
---

## Problem

After #5195 r3 (PR #5576), the ES2015 standalone census has **176 non-pass
class rows**: 122 `fail`, 54 `compile_error`. 45 of the CEs and 13 of the
fails are generator rows (#2864, other team); 30 fails are
`subclass/builtin-objects/**` (`class D extends Date/Array/TypedArray/…`
— they need the runtime NewTarget carrier the reflect lane #3371 is building
this wave; NOT this lane). The remaining **79 fails** are this lane's, in four
families:

1. **Computed accessor names — 24 rows, `Expected SameValue(«undefined», «N»)`.**
   `get [expr]() {}` / `set [expr](v) {}` (instance and static, declaration and
   expression) whose key is an expression — `cpn-class-*-accessors-computed-
   property-name-from-{expression-logical-or, -logical-and, -arithmetic,
   -function-call, -await, …}` and `accessor-name-{inst,static}-computed-in`
   — read as `undefined`: the accessor pair is not installed under the
   runtime-computed key. #5195 r3-1 made class EXPRESSIONS collect
   runtime-keyed members like declarations; the collector
   (`class-dynamic-keys.ts`) evidently handles methods and fields but not
   the accessor pair, or only literal-shaped keys. r3-3 (assignment-shaped
   computed keys) was REVERTED after review — read that review note in #5195
   before touching the collector, and keep its decline.
2. **Definition semantics — 19 rows under `language/statements/class/definition`.**
   `accessors.js`, `getters-prop-desc.js`, `setters-prop-desc.js`,
   `methods.js`, `numeric-property-names.js`: "Cannot convert undefined or
   null to object" — `Object.getOwnPropertyDescriptor(C.prototype, name)`
   returns `undefined` for a prototype method/accessor, i.e. class members
   are not reified as own properties of `C.prototype` for the descriptor
   read (enumerable false, configurable true, writable true for methods).
   `fn-name-accessor-{get,set}.js`: the descriptor's `get`/`set` function
   object's `name` (`"get x"` / `"set x"`). `getters-restricted-ids.js` /
   `setters-restricted-ids.js`: static accessors named `eval` / `arguments`.
   `methods-restricted-properties.js`, `constructable-but-no-prototype.js`:
   methods are not constructors (`new C.prototype.m()` ⇒ TypeError) and have
   no `prototype`. `prototype-getter.js` / `prototype-setter.js`:
   `C.prototype` is non-writable (assignment in strict code ⇒ TypeError; a
   setter on Function.prototype is NOT invoked, `calls` stays 0).
   `this-access-restriction.js` / `-2.js` / `this-check-ordering.js`:
   `this` before `super()` in a derived constructor ⇒ ReferenceError, and
   after `super()` the instance is the one `super` produced. `basics.js`:
   `Object.getPrototypeOf(C.prototype) === Object.prototype` and
   `C.prototype.constructor === C`. `invalid-extends.js`: a runtime
   heritage that is not a constructor (`extends` of a value the compiler
   cannot see) ⇒ TypeError — #5195 r3-5 declined everything not provable;
   this row needs the RUNTIME `IsConstructor` check on the evaluated heritage
   (the reflect lane's #4661 machinery exists — reuse, and only throw where
   node throws: a plain function, a class, and a bound function are
   constructors; arrows, methods, generators and non-callables are not).
3. **Subclass residue — 7 rows** (`binding.js`, `builtins.js`,
   `class-definition-null-proto.js`, `class-definition-null-proto-contains-
   return-override.js`, `class-definition-evaluation-empty-constructor-heritage-
   present.js`, `default-constructor-2.js`, `derived-class-return-override-
   with-object.js`) and **misc — 14 rows**: `method*/dflt-params-arg-val-not-
   undefined.js` (×4, a default parameter must NOT apply when the argument is
   present and not undefined), `elements/syntax/valid/grammar-static-ctor-
   {meth,gen-meth,accessor-meth}-valid.js` (×6 — `static constructor` as a
   generator or accessor: r3-4 covered the plain method; the accessor and
   generator spellings still fail), `strict-mode/arguments-callee.js`,
   `arguments/{access,default-constructor}.js`, `name-binding/const.js` (the
   inner class binding is immutable: assignment ⇒ TypeError).
4. **`dstr` — 16 rows** (method-parameter destructuring) share #4447's
   machinery (done): claim them LAST, only if steps 1-3 are green, and only
   the shapes whose failure is class-specific (measure first).

### Rows

Computed accessor names (24):

- `test/language/statements/class/cpn-class-decl-accessors-computed-property-name-from-expression-logical-or.js`
- `test/language/statements/class/cpn-class-decl-accessors-computed-property-name-from-expression-logical-and.js`
- `test/language/expressions/class/accessor-name-static-computed-in.js`
- `test/language/statements/class/cpn-class-decl-accessors-computed-property-name-from-assignment-expression-bitwise-or.js`
- `test/language/expressions/class/cpn-class-expr-accessors-computed-property-name-from-assignment-expression-bitwise-or.js`
- `test/language/statements/class/cpn-class-decl-accessors-computed-property-name-from-arrow-function-expression.js`
- `test/language/statements/class/cpn-class-decl-accessors-computed-property-name-from-async-arrow-function-expression.js`
- `test/language/expressions/class/cpn-class-expr-accessors-computed-property-name-from-async-arrow-function-expression.js`
- `test/language/expressions/class/accessor-name-inst-computed-in.js`
- `test/language/statements/class/cpn-class-decl-computed-property-name-from-assignment-expression-assignment.js`
- `test/language/expressions/class/cpn-class-expr-accessors-computed-property-name-from-expression-coalesce.js`
- `test/language/expressions/class/cpn-class-expr-computed-property-name-from-assignment-expression-assignment.js`
- `test/language/statements/class/cpn-class-decl-accessors-computed-property-name-from-function-expression.js`
- `test/language/expressions/class/cpn-class-expr-accessors-computed-property-name-from-function-declaration.js`
- `test/language/expressions/class/cpn-class-expr-accessors-computed-property-name-from-expression-logical-and.js`
- `test/language/expressions/class/cpn-class-expr-accessors-computed-property-name-from-generator-function-declaration.js`
- `test/language/statements/class/cpn-class-decl-accessors-computed-property-name-from-expression-coalesce.js`
- `test/language/expressions/class/cpn-class-expr-accessors-computed-property-name-from-expression-logical-or.js`
- `test/language/expressions/class/cpn-class-expr-accessors-computed-property-name-from-arrow-function-expression.js`
- `test/language/expressions/class/cpn-class-expr-accessors-computed-property-name-from-assignment-expression-assignment.js`
- `test/language/expressions/class/cpn-class-expr-accessors-computed-property-name-from-function-expression.js`
- `test/language/statements/class/cpn-class-decl-accessors-computed-property-name-from-assignment-expression-assignment.js`
- `test/language/statements/class/cpn-class-decl-accessors-computed-property-name-from-function-declaration.js`
- `test/language/statements/class/cpn-class-decl-accessors-computed-property-name-from-generator-function-declaration.js`

Definition (19):

- `test/language/statements/class/definition/getters-restricted-ids.js`
- `test/language/statements/class/definition/methods-restricted-properties.js`
- `test/language/statements/class/definition/prototype-setter.js`
- `test/language/statements/class/definition/fn-name-accessor-set.js`
- `test/language/statements/class/definition/accessors.js`
- `test/language/statements/class/definition/this-access-restriction-2.js`
- `test/language/statements/class/definition/setters-restricted-ids.js`
- `test/language/statements/class/definition/constructable-but-no-prototype.js`
- `test/language/statements/class/definition/setters-prop-desc.js`
- `test/language/statements/class/definition/fn-name-accessor-get.js`
- `test/language/statements/class/definition/methods-gen-yield-as-yield-operand.js`
- `test/language/statements/class/definition/methods.js`
- `test/language/statements/class/definition/this-check-ordering.js`
- `test/language/statements/class/definition/getters-prop-desc.js`
- `test/language/statements/class/definition/prototype-getter.js`
- `test/language/statements/class/definition/this-access-restriction.js`
- `test/language/statements/class/definition/basics.js`
- `test/language/statements/class/definition/invalid-extends.js`
- `test/language/statements/class/definition/numeric-property-names.js`

Subclass residue (7):

- `test/language/statements/class/subclass/class-definition-null-proto-contains-return-override.js`
- `test/language/statements/class/subclass/binding.js`
- `test/language/statements/class/subclass/class-definition-evaluation-empty-constructor-heritage-present.js`
- `test/language/statements/class/subclass/default-constructor-2.js`
- `test/language/statements/class/subclass/builtins.js`
- `test/language/statements/class/subclass/class-definition-null-proto.js`
- `test/language/statements/class/subclass/derived-class-return-override-with-object.js`

Misc (14):

- `test/language/statements/class/method-static/dflt-params-arg-val-not-undefined.js`
- `test/language/expressions/class/elements/syntax/valid/grammar-static-ctor-meth-valid.js`
- `test/language/expressions/class/method-static/dflt-params-arg-val-not-undefined.js`
- `test/language/expressions/class/elements/syntax/valid/grammar-static-ctor-gen-meth-valid.js`
- `test/language/statements/class/elements/syntax/valid/grammar-static-ctor-gen-meth-valid.js`
- `test/language/statements/class/strict-mode/arguments-callee.js`
- `test/language/statements/class/method/dflt-params-arg-val-not-undefined.js`
- `test/language/statements/class/elements/syntax/valid/grammar-static-ctor-accessor-meth-valid.js`
- `test/language/statements/class/arguments/default-constructor.js`
- `test/language/statements/class/name-binding/const.js`
- `test/language/statements/class/elements/syntax/valid/grammar-static-ctor-meth-valid.js`
- `test/language/expressions/class/method/dflt-params-arg-val-not-undefined.js`
- `test/language/expressions/class/elements/syntax/valid/grammar-static-ctor-accessor-meth-valid.js`
- `test/language/statements/class/arguments/access.js`

dstr (16, last):

- `test/language/expressions/class/dstr/gen-meth-dflt-ary-ptrn-elem-ary-empty-init.js`
- `test/language/expressions/class/dstr/gen-meth-static-dflt-obj-ptrn-prop-ary.js`
- `test/language/statements/class/dstr/gen-meth-ary-ptrn-elem-ary-empty-init.js`
- `test/language/statements/class/dstr/meth-static-dflt-obj-ptrn-prop-ary.js`
- `test/language/expressions/class/dstr/gen-meth-dflt-obj-ptrn-prop-ary.js`
- `test/language/statements/class/dstr/gen-meth-static-dflt-ary-ptrn-elem-ary-empty-init.js`
- `test/language/expressions/class/dstr/gen-meth-static-ary-ptrn-elem-ary-empty-init.js`
- `test/language/expressions/class/dstr/gen-meth-ary-ptrn-elem-ary-empty-init.js`
- `test/language/statements/class/dstr/meth-dflt-obj-ptrn-prop-ary.js`
- `test/language/statements/class/dstr/gen-meth-dflt-ary-ptrn-elem-ary-empty-init.js`
- `test/language/statements/class/dstr/gen-meth-static-dflt-obj-ptrn-prop-ary.js`
- `test/language/expressions/class/dstr/meth-dflt-obj-ptrn-prop-ary.js`
- `test/language/expressions/class/dstr/meth-static-dflt-obj-ptrn-prop-ary.js`
- `test/language/statements/class/dstr/gen-meth-dflt-obj-ptrn-prop-ary.js`
- `test/language/statements/class/dstr/gen-meth-static-ary-ptrn-elem-ary-empty-init.js`
- `test/language/expressions/class/dstr/gen-meth-static-dflt-ary-ptrn-elem-ary-empty-init.js`

Gated, not claimed — builtin-objects subclassing (30, #3371 NewTarget carrier):

- `test/language/statements/class/subclass/builtin-objects/RegExp/regular-subclassing.js`
- `test/language/statements/class/subclass/builtin-objects/NativeError/EvalError-message.js`
- `test/language/statements/class/subclass/builtin-objects/Function/regular-subclassing.js`
- `test/language/statements/class/subclass/builtin-objects/NativeError/URIError-message.js`
- `test/language/statements/class/subclass/builtin-objects/Date/regular-subclassing.js`
- `test/language/statements/class/subclass/builtin-objects/Error/message-property-assignment.js`
- `test/language/statements/class/subclass/builtin-objects/NativeError/TypeError-message.js`
- `test/language/statements/class/subclass/builtin-objects/Array/length.js`
- `test/language/statements/class/subclass/builtin-objects/GeneratorFunction/instance-length.js`
- `test/language/statements/class/subclass/builtin-objects/Number/regular-subclassing.js`
- `test/language/statements/class/subclass/builtin-objects/NativeError/ReferenceError-message.js`
- `test/language/statements/class/subclass/builtin-objects/ArrayBuffer/regular-subclassing.js`
- `test/language/statements/class/subclass/builtin-objects/RegExp/lastIndex.js`
- `test/language/statements/class/subclass/builtin-objects/Function/instance-name.js`
- `test/language/statements/class/subclass/builtin-objects/NativeError/RangeError-message.js`
- `test/language/statements/class/subclass/builtin-objects/Function/instance-length.js`
- `test/language/statements/class/subclass/builtin-objects/TypedArray/regular-subclassing.js`
- `test/language/statements/class/subclass/builtin-objects/GeneratorFunction/super-must-be-called.js`
- `test/language/statements/class/subclass/builtin-objects/String/regular-subclassing.js`
- `test/language/statements/class/subclass/builtin-objects/GeneratorFunction/instance-prototype.js`
- `test/language/statements/class/subclass/builtin-objects/String/length.js`
- `test/language/statements/class/subclass/builtin-objects/GeneratorFunction/instance-name.js`
- `test/language/statements/class/subclass/builtin-objects/Symbol/new-symbol-with-super-throws.js`
- `test/language/statements/class/subclass/builtin-objects/Boolean/regular-subclassing.js`
- `test/language/statements/class/subclass/builtin-objects/Array/contructor-calls-super-multiple-arguments.js`
- `test/language/statements/class/subclass/builtin-objects/DataView/regular-subclassing.js`
- `test/language/statements/class/subclass/builtin-objects/GeneratorFunction/regular-subclassing.js`
- `test/language/statements/class/subclass/builtin-objects/NativeError/SyntaxError-message.js`
- `test/language/statements/class/subclass/builtin-objects/Proxy/no-prototype-throws.js`
- `test/language/statements/class/subclass/builtin-objects/Promise/regular-subclassing.js`

## Implementation Plan — r4 (2026-09-04, Fable)

**Step 0 — inventory.** Isolate-run the 80 claimed rows on base and lane
trees; run the 783-row `class` control sweep from #5195 r3 (both
`language/statements/class/**` and `language/expressions/class/**` ES2015
rows) and keep the passing list. Read #5195's three review rounds (the
"provable predicate resolving by NAME" family) before writing any predicate.

**Step 1 — computed accessor names (24).** In `class-dynamic-keys.ts`,
extend the runtime-keyed member collection to `get`/`set` accessor pairs:
evaluate the key expression ONCE in definition order (`ToPropertyKey`),
then install (or merge into) the accessor descriptor on `C.prototype` /
`C` (static) with `enumerable: false, configurable: true`; a later member
with the same runtime key replaces the earlier one (spec: define, not
add). Keep the r3-3 decline for assignment-shaped keys. Node-parity matrix:
key from `||`, `&&`, `??`, arithmetic, a call, `in`, a string
concatenation, a symbol, and a numeric key; getter-only, setter-only, both;
instance and static; declaration and expression.

**Step 2 — definition semantics (19).** (a) Reify prototype/static members
as own properties visible to `Object.getOwnPropertyDescriptor`,
`Object.getOwnPropertyNames`, `hasOwnProperty` with the spec attributes
(methods/accessors: enumerable false, configurable true; methods writable
true) — measure how the r3 static-metadata reification (`class-static-
metadata.ts`) already answers `C.caller`/`C.arguments` and extend the same
mechanism to the descriptor read rather than adding a second reification.
(b) `C.prototype` attributes: writable false, enumerable false,
configurable false; strict assignment throws; no setter invoked. (c)
Accessor function `name` = `"get x"`/`"set x"`. (d) Methods are not
constructors and have no `prototype` (the reflect lane's `IsConstructor`
classifier must answer false for them — coordinate through the report, do
not fork the classifier). (e) `this` before `super()` ⇒ ReferenceError:
a per-constructor "this initialised" flag checked on every `this` read in a
DERIVED constructor body before the `super()` call site, with the flag set
by `super()`; `this-check-ordering.js` pins that the argument evaluation
of `super(...)` happens before the check. (f) `invalid-extends.js`: runtime
IsConstructor on the evaluated heritage — extend
`class-heritage-check.ts::emitStandaloneHeritageCheck` with a RUNTIME arm
for heritages the compiler cannot classify, throwing only when the
classifier says "not a constructor" at runtime (never on a static guess).

**Step 3 — subclass residue + misc (21).** Read each row; most are one-line
semantics: `default-constructor-2.js` (the implicit derived constructor
forwards ALL arguments — `...args`), `class-definition-null-proto*.js`
(`extends null`: `C.prototype`'s [[Prototype]] is null, `new C` throws
TypeError unless the constructor returns an object), `binding.js` (the
inner binding is visible in the heritage/body and immutable),
`dflt-params-arg-val-not-undefined` (default only when `undefined`),
`grammar-static-ctor-*-valid` (`static get constructor()`, `static *
constructor()` are ordinary statics — extend r3-4's `isStaticCtorMethod`
to accessors and generators, and the early-error twin in
`compiler/early-errors/module-rules.ts::isStaticCtorMethodMember`),
`arguments-callee.js` (`arguments.callee` in class code ⇒ TypeError),
`name-binding/const.js`.

**Step 4 — dstr (16, conditional).** Only the class-specific shapes.

**Order-preservation constraints.** Classes with no computed accessor keys,
no `extends` of an unclassifiable value and no `this`-before-`super`
compile to the same bytes as base on every target; the #5195, #5309 and
#5312 pins stay green unchanged. Every predicate that decides to THROW needs
the single-assignment / shadowing proof or a runtime check — never a name.

## Acceptance criteria

- 80 claimed rows `pass` (isolated, standalone) or given up with the
  mechanism; the 30 builtin-objects rows and 13 generator rows recorded as
  gated.
- Zero rows lost in the 783-row class sweep vs the base tree.
- `tests/issue-5318-r4-*.test.ts` per step with node-parity matrices;
  engine-relative where node 22/25 differ.
- Gates, typecheck, lint green.

## Lane protocol (applies to every step above)

- **Worktree only.** Work in the worktree the workflow gave you; branch from the
  merge-base you were spawned on and `git pull --no-rebase --no-edit origin main`
  before the first source edit. `git merge` is hook-blocked in the repo root;
  `git pull --no-rebase` is not. Link `node_modules` and `test262` DIRECTLY to
  `/home/user/js2/node_modules` and `$(readlink -f /home/user/js2/test262)` (no
  symlink chains through sibling worktrees). Copy
  `/home/user/js2/.test262-cache/quickjs*` into the worktree's `.test262-cache/`
  and run `node scripts/build-quickjs-eval-provider.mjs` there, or every
  eval-dependent row fails fast with "quickjs provider is not built" and hides
  both wins and regressions.
- **Measure, do not predict.** Every row you claim flips is run with
  `npx tsx scripts/run-test262-paths.mts --isolate <list> --standalone` on BOTH
  a `git archive origin/main` base tree and the lane tree; the enclosing control
  corpus named in the plan is re-run the same way and every base-pass row must
  still pass. A `compile_timeout` under load is re-run alone before it counts.
  Name the artifact and the time for every number you write down.
- **The failure family to hunt for is "a working program now throws."** Every
  confirmed regression across the last four waves was a "provable" predicate
  resolving by NAME or by declaration shape without a single-assignment /
  shadowing proof. Decline to base unless the proof holds under reassignment,
  destructuring, loop heads, parameters, `eval`/`with` and shadowing — and
  never let a new arm change the answer of a program that worked on base.
- **Node is the oracle, but the engine differs.** CI runs node 25; this
  container runs node 22 (a node 25 lives at
  `/home/user/js2/.tmp/wrap/node25/cache/_npx/8758e404b5eed2f3/node_modules/node/bin`).
  A pin that asserts node's answer must probe the running engine, not assert a
  fixed value, when the two disagree (sloppy-function own `caller`/`arguments`
  is the known case).
- **Do not touch the other team's territory:** the generator carrier (#2864,
  every `__gen_*`/`__create_generator` row), the promise/microtask carrier
  (#2867), and built-in method reflection (#2175 — `length.js`/`name.js`/
  `prop-desc.js`/`not-a-constructor.js` rows and the
  "`Object.prototype.toString` / `Function.prototype.call` is not yet
  implemented in --target standalone" rows). Leave those rows out of your
  claims and your acceptance list; record them as gated.
- **Gates before every commit, chained:** `node scripts/check-loc-budget.mjs &&
  node scripts/check-func-budget.mjs && node scripts/check-coercion-sites.mjs
  && npm run -s check:oracle-ratchet && npm run -s check:dead-exports`, then
  again with `LOC_GATE_BASE=$(git rev-parse origin/main)`; plus
  `pnpm run -s check:speculative-rollback` (a raw `fctx.body.length = n`
  rollback outside `context/speculative.ts` fails CI — use
  `withSpeculativeCompile`/`probeCompiledType`), `check:stack-balance`,
  `check:codegen-fallbacks`, `check:any-box-sites`, TS7 typecheck
  (`node node_modules/typescript7/lib/tsc.js --noEmit -p tsconfig.ts7.json`)
  and `pnpm run -s lint`. Growth grants go in THIS issue's frontmatter
  (`loc-budget-allow` / `func-budget-allow`) with a dated rationale; never edit
  `scripts/*-baseline.json`. New codegen type queries go through `ctx.oracle`.
- **Tests:** `tests/issue-<id>-r4-*.test.ts` pin every kept row through
  `runTest262File(file, "issue-<id>", 60_000, "standalone")` plus node-parity
  probes compiled with `compile(source, { target: "standalone", allowJs: true,
  skipSemanticDiagnostics: true })`, asserting `result.imports` is `[]`. Run
  them at the CI fork heap, single fork:
  `VITEST_FORK_MAX_OLD_SPACE_SIZE=4096 npx vitest run tests/issue-<id>*.test.ts
  --pool=forks --poolOptions.forks.singleFork=true --no-file-parallelism
  --dangerouslyIgnoreUnhandledErrors`.
- **Commits:** author stays the repo's configured identity; subject ends with
  ` ✓`; `SKIP_SLOW_PRECOMMIT=1`; never `--no-verify`; trailers
  `Model: Claude Opus 5 Medium`, `Co-Authored-By: Claude Opus 5
  <noreply@anthropic.com>`. Commit each step separately with the measurement
  in the body. Do NOT push, open a PR, or enqueue — the integrator merges the
  lane branch, validates the combined tree and opens the PR.
- **Report** (your final message): the per-step row table (base → lane, kept /
  given up), the control-corpus result, gate status, the worktree path and head
  sha, and every residual with its mechanism.


## Implementation Plan — r5 / round 2 (2026-09-05, Fable lane; Opus-medium implements)

Scope: restore the nested-class static-accessor installs the round-1
compiled-body gate over-declines (see "Review round 1 — reviewer verdict, and
the round-2 residual" above), then the object-literal computed-key residuals
that share r4's evaluated-key install mechanism.

1. **Tri-state gate with a hardened syntactic fallback** —
   `src/codegen/class-static-sidecar.ts::staticAccessorHalfIsReceiverFree`
   becomes `readsThis === false || (readsThis === undefined &&
   syntacticallyReceiverFree(half))`, where `readsThis =
   compiledBodyReadsThis(ctx, funcIdx)` (src/codegen/closures/method-
   trampolines.ts) and `syntacticallyReceiverFree` is the HARDENED walker
   round 1 measured and discarded: it descends into nested class-likes and
   nested function-likes' computed names, parameter defaults and computed
   keys; it counts `this`, `super`, `arguments`, `eval`, `new.target` anywhere
   in that subtree as receiver-reading; anything `genBodyReferencesThis` skips
   but `methodBodyReadsThis` would flag counts as receiver-reading. A `true`
   compiled answer always wins (decline). Never a trap: before shipping,
   compile every nested-class shape you can write (`this` in a nested arrow /
   default parameter / computed key of a nested member / via `arguments` / in
   a nested class's static block, field, method / `super.x` / `eval`) and
   confirm that once the enclosing function has finished compiling
   `compiledBodyReadsThis` agrees with the walker; a disagreement in the
   unsafe direction (walker says free, compiled body reads local 0) is a bug
   in the walker to fix, not a shape to admit.
2. **Object-literal computed keys that share the class mechanism** — from
   the census, language/computed-property-names/{object/accessor/getter,
   setter, getter-super, setter-super, object/method/super, object/method/
   number (illegal cast), object/method/symbol, basics/symbol, class/method/
   symbol, class/method/string, class/static/method-symbol-order,
   to-name-side-effects/class}.js. Inventory each row's mechanism on the
   checkout first (probe + node). Implement ONLY the rows whose fix is the
   evaluated-key install r4 built for classes (`class-proto-accessors.ts`
   pattern: symbol / numeric / runtime-string keys installed under their
   evaluated key, accessor pairs merged, install order = source order);
   record every other row (super in object-literal methods belongs to the
   super lane; the `illegal cast` needs its cast named) with its mechanism.

Measurement protocol: base = `git archive origin/main`; node 22 oracle, node 25
for changed test files; harness `.claude/worktrees/.../.tmp/r1/multi.mts`
pattern (recreate as `.tmp/w5/5318/multi.mts` if the old worktree is gone);
probes h3/h4/g1/d1 from the round-1 residual are one-liners above — recreate
them. Rebuild the compiler bundle AND `node scripts/build-quickjs-eval-provider.mjs`
after the last src edit before any test262 run.

Acceptance: (a) h3 probeH = 23, h4 all six placements = node, g1 probeFnMixed
= 23, d1 probeHoist = 23, t1.js stays base's -1 with no trap; (b) the 783-row
class control (list from the r4 section; regenerate from the census tsv if the
old list is gone) is ≤ 246 non-pass with ZERO rows lost against origin/main
(set-diff of non-pass paths; timeouts re-run alone at COMPILER_POOL_SIZE=1);
(c) tests/issue-5318-r4-computed-accessor-keys.test.ts gains pins for h3, h4
(six placements), g1, d1, t1 and the trap-safety matrix, all with
`result.imports` [] on standalone; (d) wasi and host byte-identical to
origin/main on the reviewer's b1/b2/c1/d1/a1/h1 shapes; (e) all gates green
bare and with `LOC_GATE_BASE=origin/main`; grants in this frontmatter.

## 2026-09-04 r4 implementation (Opus)

Worktree `/home/user/js2/.claude/worktrees/wf_a9776683-b00-3`, branch
`worktree-wf_a9776683-b00-3`, spawned at `f9bf876899`, `git pull --no-rebase`
of `origin/main` = `46c12b01d6` merged in after Step 1. Base tree for every A/B
is `git archive origin/main` (`46c12b01d6`) unpacked in `.tmp/base`, with its
own compiler + runtime bundles and its own quickjs eval adapter. All row runs
are `npx tsx scripts/run-test262-paths.mts --isolate <list> --standalone`,
`COMPILER_POOL_SIZE=2`.

### Step 0 — inventory (2026-09-05 02:10–02:17 UTC)

The 64 claimed non-`dstr` rows on the base tree: **0 pass, 64 fail**, zero
compile errors. That matches the plan's census, so the plan's row list is the
one measured here.

### Step 1 — computed accessor names (committed)

Diagnosis first, because the plan's guess ("the collector handles methods and
fields but not the accessor pair") is not what the probes found. The collector
(`class-dynamic-keys.ts::classMemberComputedKeyIsRuntime`) has covered
`get`/`set` since #5195. Two DIFFERENT defects downstream of it made every row
in the family read `undefined`:

1. **The pair erases itself.** A runtime-keyed `get [k]` and `set [k]` register
   under two different synthetic names (`__cmdyn$0`, `__cmdyn$1`) — the
   collector cannot know at compile time that the two key expressions evaluate
   to one property key. `emitClassProtoAccessorInstalls` then issued two
   `__defineProperty_accessor` calls with the same runtime key under the legacy
   flag word, whose documented meaning is "both halves specified", so the
   trailing `set` blanked the `get`. The runtime already implements the
   §10.1.6.3 merge behind bits 8/9; a dynamic half now sets only its own bit.
   A folding key keeps the legacy encoding — its two halves are ONE entry, so
   replace-both is already correct and those modules are byte-identical.
2. **Static accessors were never installed.** `class-static-sidecar.ts`
   collected static METHODS only; its module header recorded the reason
   (an installed half takes the class STRUCT as `this` while
   `__call_accessor_get` hands it the sidecar `$Object`, and that cast traps).
   They are installed now, gated on a SYNTACTIC predicate: the half's body
   never mentions `this` or `super` in its own receiver scope
   (`genBodyReferencesThis`). A half that reads the receiver is still declined
   and keeps base's missing-property answer — a wrong answer, not a new throw.
   The predicate is syntactic, not a read of the compiled body, because the
   sidecar is emitted at ClassDefinitionEvaluation, possibly before that body
   exists, where an empty instruction list would read as "receiver-free".

**Measured 2026-09-05 02:43–02:50 UTC**, 64 claimed rows, lane vs the `.tmp/base`
tree: **0 → 18 pass**, no row moved the other way. The 18 are 9
`cpn-class-expr-accessors-*` and 9 `cpn-class-decl-accessors-*`. Three rows
reported `compilation timeout` under four-lane load and were re-run alone.

Pins: `tests/issue-5318-r4-computed-accessor-keys.test.ts` — the 18 rows
through `runTest262File(..., "standalone")`, an 11-probe node-parity matrix
(get-only / set-only / pair / static get / static pair, plus keys from `+`,
`??` and a call), the folded-key order-preservation control, and the
receiver-reading static accessor that must still decline. Every standalone
control asserts `result.imports` is `[]`.

### Control corpus — 783-row class sweep

Same corpus #5195 r3 used: the non-recursive rows of
`language/{statements,expressions}/class`, plus
`statements/class/{definition,subclass}` and `expressions/super` — 783 rows,
isolated, standalone.

| | non-pass |
|---|---|
| base (`.tmp/base`, `46c12b01d6`) | 271 |
| this lane | **246** |

**25 rows flip non-pass → pass, ZERO rows move the other way, and no row that
passes on base changes status.** 24 of the 25 are the `cpn-class-*-accessors-*`
family this step fixed — 18 the plan claimed plus **6 the plan did not list**
(`-assignment-expression-coalesce`, `-assignment-expression-logical-or` and
`-await-expression`, in both the decl and expr lanes). The 25th,
`subclass/builtin-objects/Function/super-must-be-called.js`, is a #3371-gated
row and is not this step's; it is reported as a bonus, not a claim.

Two measurement caveats, both resolved rather than assumed:

- 246 rows of the first lane sweep returned `error` with `ENOENT` — the shared
  `test262` checkout was momentarily mid-checkout under another lane. They were
  re-run afterwards and their real statuses folded in.
- 19 rows (16 `private-*-multiple-evaluations-of-class-*`, plus
  `definition/{methods-restricted-properties,basics}.js` and
  `subclass/class-definition-null-proto.js`) reported `compile_error:
  compilation timeout` under four-lane load. Re-run alone on an idle box they
  are **`fail` on BOTH trees, 19/19** — load artifacts, not status changes.

### Gates (merged tree, `origin/main` = `46c12b01d6` merged in)

`check-loc-budget` · `check-func-budget` (both bare AND with
`LOC_GATE_BASE=46c12b01d6`: "no unallowed growth in 2 changed src files, net
+167 LOC") · `check-coercion-sites` · `check:oracle-ratchet` ·
`check:dead-exports` · `check:speculative-rollback` · `check:stack-balance` ·
`check:codegen-fallbacks` · `check:any-box-sites` · TS7 `--noEmit` ·
`lint` — all exit 0. `tests/issue-5318-r4-computed-accessor-keys.test.ts`:
32/32 at the CI fork heap, single fork, under BOTH node 22 (local) and node 25
(CI's version).

No growth grant was needed: the two touched files are already on this issue's
`loc-budget-allow`-adjacent surface and the gate reported no unallowed growth,
so nothing was added to the frontmatter.

### Given up this pass, with the mechanism

- **`c[k] = v` never reaches an installed setter.** The class prototype/sidecar
  lookup arm is prepended into `__extern_get` / `__extern_get_idx` only
  (`class-proto-lookup.ts::fillClassProtoLookupArm`); there is no
  `__extern_set` twin, so a write through a runtime-keyed setter is silently
  dropped. Base behaves the same way — this step neither fixed nor broke it —
  and it is exactly why `accessor-name-inst-computed-in.js` and
  `accessor-name-static-computed-in.js` still fail: both assert through
  `C.prototype.<key> = …`. Pinned as `RESIDUAL:` cases in the test file.
- **The four `-computed-property-name-from-assignment-expression-assignment`
  rows** are the r3-3 shape #5195's review reverted. The decline is kept.
- **Every `definition/*` descriptor row** (`accessors.js`,
  `getters-prop-desc.js`, `setters-prop-desc.js`, `methods.js`,
  `numeric-property-names.js`, `getters-restricted-ids.js`,
  `setters-restricted-ids.js`) and the six `grammar-static-ctor-*-valid` rows
  need the same thing: an own-property surface on the CLASS OBJECT
  (`gOPD(C, 'staticX')`, `C.hasOwnProperty('constructor')`). The static sidecar
  is built only for a class that has a static member with a RUNTIME key, and
  widening it to every class with statics additionally needs the reflective
  natives redirected, not just `__extern_get` — that is #5195 cluster B, and it
  is a bigger piece than this pass could take safely.
- **`dflt-params-arg-val-not-undefined` (4 rows)** is not a default-parameter
  bug. The method's parameters take their wasm type from the default
  expression (`aFalse = falseCount += 1` ⇒ f64), so the call
  `C.prototype.method(false, '', NaN, 0, null, obj)` coerces `false` to `0`
  before the body sees it. Fixing it means widening a parameter whose default
  and call sites disagree to the any-channel — a value-representation change,
  not a class change.
- **`this-access-restriction*.js` / `this-check-ordering.js`,
  `name-binding/const.js`, `strict-mode/arguments-callee.js`** all require
  ADDING a throw. The lane rule is that a predicate may only throw where it
  holds under reassignment, shadowing, destructuring, parameters and `eval`;
  none of these was measured to that standard this pass, so none was started.
- **`arguments/{access,default-constructor}.js`, `default-constructor-2.js`**
  need the implicit derived constructor to forward ALL arguments
  (`args.length` reads 0 where node reads 3). That is the constructor ABI, and
  it is shared with the #3371 NewTarget work; left to that lane.
- **Gated, not claimed:** the 30 `subclass/builtin-objects/**` rows (#3371),
  the generator rows (#2864) and the 16 `dstr` rows (step 4 was conditional on
  steps 1-3 being green).

### Review round 1 (2026-09-05)

Opus fix round in `/home/user/js2/.claude/worktrees/wf_05fc6ce9-91e-2`, branch
`worktree-wf_05fc6ce9-91e-2`, the lane branch merged in fast-forward. Same A/B
trees as the r4 pass: `base` = `.tmp/rev5318/base` (`origin/main` 46c12b01d6),
`lane` = the lane worktree, `fix` = this one. Every probe below was run on all
three with `node` (v25.9.0) as the oracle; the harness is
`.tmp/r1/multi.mts` (a three-tree version of the reviewer's `multi.mts`).

Three findings were reported, all standalone-only. Two are FIXED, one is
RECORDED with its repro. `wasi` and the JS-host lane are untouched — nothing
outside `ctx.standalone`'s sidecar path changed.

#### Finding 1 (high) — §15.7.14 declaration order: FIXED

Reported as an ordering defect. It is TWO defects, and the ordering one alone
does not fix it — measured, not assumed:

1. **Order.** `emitClassStaticSidecar` emitted every `collectStaticMethods`
   entry, then every `collectStaticAccessors` entry, discarding `decl.members`
   order. Replaced by ONE pass building an ordered `StaticSidecarEntry[]`, with
   methods and accessor entries interleaved: a later member under the same
   FOLDED key replaces the earlier one in place (matching
   `OrdinaryDefineOwnProperty`, which does not move an existing key), and the
   two halves of one accessor merge into a single entry. A RUNTIME key cannot
   be deduplicated at compile time at all — its registered name is a synthetic
   `__cmdyn$<n>` and only ClassDefinitionEvaluation knows which collide — so
   for those the emitted install ORDER is the entire mechanism.
2. **The install was a silent no-op.** With the order corrected, `t2.js`
   still answered 11. The static method's flag word (`METHOD_FLAGS = 0x01|0x04`)
   omits bit 7, `HOST_HAS_VALUE`. §10.1.6.3 step 6 reads a descriptor with
   neither `[[Value]]` nor `[[Writable]]` as GENERIC, and
   `object-runtime-descriptors.ts`'s `keepAccessor` arm then updates the
   attributes and leaves the accessor's halves LIVE. So the method install
   never replaced anything, in EITHER order. `METHOD_FLAGS` now carries bit 7.
   The prototype installs (`class-proto-object.ts`) keep the old constant and
   are byte-identical: they only ever define a fresh key, where the bit is not
   read.

Measured (`probeP3`, node = 9):

| probe | node | base | lane | fix |
|---|---|---|---|---|
| `t2.js` accessor-then-method | 9 | 9 | **11** | **9** |
| `t7` method-then-accessor (node 11) | 11 | 9 | 11 | **11** |
| `m2.js probeP3` | 2 | 2 | **11** | **2** |
| `m2.js probeP9` | 2 | -1 | -1 | **2** |
| distinct keys `k`/`m` both reachable | 11/9 | -1/9 | 11/9 | 11/9 |

#### Finding 2 (high) — a nested class hid a receiver read: FIXED

`staticAccessorHalfIsReceiverFree` used `genBodyReferencesThis`, which stops
descending at `ts.isClassLike`. `static get [k]() { class X { static f = this; }
return 6; }` therefore read as receiver-free, the half was installed, and the
call trapped uncatchably ("dereferencing a null pointer") where base had merely
answered `undefined` — strictly worse than the missing property it was meant to
fix.

Two candidate fixes were both implemented and measured:

- A **conservative syntactic walker** (descend into nested classes; count a
  nested function-like's computed name). It fixes the trap, but it also
  DECLINES halves that are genuinely receiver-free — measured on `m5.js`, it
  turned `probeA7`-shaped correct answers into missing properties.
- **The compiled body**, which is what shipped: `compiledBodyReadsThis` (a new
  tri-state export of the `local.get 0` scan `closures/method-trampolines.ts`
  already runs for its own trampolines). The half's funcMap body is already
  filled when the sidecar is emitted — verified, it answers `false`, not
  `undefined`, for the whole `cpn-class-*-accessors-*` family — so this is
  available AND cannot be wrong by construction. `undefined` (no defined
  function, or a minted-but-EMPTY body) is a decline; an empty instruction list
  must never read as "receiver-free", which is the hazard the original header
  named as the reason to stay syntactic.

Measured on `m5.js` and `t1.js` (node / base / lane / fix):

| probe | node | base | lane | fix |
|---|---|---|---|---|
| `t1.js probeC2` (nested class `this`) | 6 | -1 | **TRAP** | **-1** |
| `t1.js probeCatch` (is the trap catchable?) | 6 | undefined | **TRAP** | **undefined** |
| `m5 probeA2` (same shape) | 6 | -1 | **TRAP** | **-1** |
| `m5 probeA4` (`typeof this`) | 2 | -1 | -1 | **2** |
| `m5 probeA1/A6/A7` | 5/7/7 | -1 | 5/7/7 | 5/7/7 |
| `m5 probeA3/A5` (arrow `this`, `super.f`) | 2/3 | -1 | -1 | -1 |

`t1` answers base's `-1` and no longer throws, which is the pin the review
asked for. It is a WRONG answer (node says 6) — closing it needs the per-half
dummy-receiver trampoline the module header already names, not a predicate
change. `probeA4` is a bonus: the compiled-body gate installs a half the
syntactic one declined, and it agrees with node.

**Cost of the gate, pinned:** it over-declines one measured shape. A half
containing an object literal whose computed key only COMPARES `this`
(`{ [this === undefined ? "a" : "b"]() {} }`) emits a `local.get 0` that never
dereferences, so installing it was safe and the lane answered node's 6; the fix
answers `-1`. The gate cannot tell a comparing read from a dereferencing one,
and a dereferencing one is an uncatchable trap, so the decline is the deliberate
direction. Pinned as `OVER-DECLINE` in the test file so the cost is visible if
the gate is ever refined.

#### Finding 3 (low) — a static FIELD does not shadow the sidecar: RECORDED

Not fixed, and the declaration-order pass cannot reach it. Static fields keep
the `staticProps` global lowering and never enter the sidecar; mirroring a
mutable slot there would give it two sources of truth, which is the module's
standing exclusion. §15.7.14 runs static field initializers AFTER every method
and accessor is installed, so node answers the FIELD in BOTH orders:

| probe (`m3.js`) | node | base | lane | fix |
|---|---|---|---|---|
| `probeQ1` accessor-then-field | 7 | -1 | 11 | 11 |
| `probeQ2` field-then-accessor | 7 | -1 | 11 | 11 |

Base answers `undefined`, the lane and the fix answer the accessor — all three
are wrong, and this is not a regression against a working program. Closing it
means widening the sidecar to static fields (with an ordering rule that puts
every field after every method and accessor, regardless of source position) and
resolving the mutable-slot duplication. Recorded in the module header and
pinned in the test file with the node answer alongside.

#### Also found, RECORDED not fixed — the prototype twin of finding 1

`class G { get [k]() { return 2; } [k]() { return 1; } }` — a prototype method
textually after a same-key accessor — answers the accessor where node answers
the method. Same two causes: `class-proto-object.ts` installs methods first and
accessors second (its own #4455 note), and its method flag word omits bit 7 for
the same reason. It is **base-equal**: on `m13.js probeG2` base, lane and fix
all answer 2 where node answers 1, so the r4 work neither caused nor changed it.

The first pin written for this asserted 2 and FAILED — the isolated one-class
shape reaches NEITHER member on base or on this tree, so the ordering never gets
a chance to be wrong there. `m13.js`, which puts four such classes in one
module, is where the members ARE reached and the ordering shows. The pin now
records the measured isolated answer with that distinction written next to it;
fixing the ordering needs its own control sweep and is not this round's.

Also base-equal and unchanged: `m4 probeN2`/`probeZ` (a `[x + 2]` key and its
side effect), `m2 probeP7` (a nested class expression's static accessor),
`m5 probeA3`/`probeA5` (an arrow-captured `this`, `super.f` in a static
accessor), and `m13 probeG1`.

#### Rows and controls

- **`tests/issue-5318-r4-computed-accessor-keys.test.ts`: 45/45**, single fork
  at `VITEST_FORK_MAX_OLD_SPACE_SIZE=4096`, under BOTH node 22 (local) and node
  25 (CI's version). The file grew from 32 to 45 tests: the three findings plus
  the two residuals above, each with its node oracle.
- **r3 pins: 225/225** — `tests/issue-5195-es2015-class-r2.test.ts`,
  `issue-5195-r3-heritage-check`, `issue-5195-r3-restricted-properties`,
  `issue-5195-r3-review`, `issue-5309-child-field-shadows-parent-method`,
  `issue-5312-uninitialised-field-reads-undefined`.
- **The 24-row `cpn` list: 18 pass / 6 fail**, unchanged from the r4 pass. The
  6 are the four `-assignment-expression-assignment` rows whose decline #5195's
  review set, plus the two `accessor-name-{inst,static}-computed-in` rows that
  need an `__extern_set` class arm.
- **The 783-row class control, re-run whole on this tree: 246 non-pass** —
  identical to the lane's 246, against base's 271. **Zero rows worse than the
  lane and zero worse than base**; the 25 rows the r4 pass flipped are all still
  flipped.

  Two rows read as regressions in the raw sweep (`cptn-decl.js`, which base
  passes, and `subclass/builtin-objects/Function/super-must-be-called.js`, the
  r4 pass's #3371-gated bonus). Both are an INFRASTRUCTURE artifact, diagnosed
  and re-measured rather than assumed: the quickjs eval adapter is cached under
  a key derived from `compiler-bundle.mjs`, and this session built the bundle
  BEFORE editing `src/`, so every runtime-eval row in the sweep hit "the quickjs
  provider is not built" for the new key. 40 rows carried that error. Rebuilding
  the provider and re-running all 40 alone: exactly those 2 pass, and the other
  38 are non-pass on the lane and on base too, so nothing else was masked.
  **Rebuild the eval provider AFTER the last `src/` edit, not before** — the
  bundle key moves with the source.
- **Reviewer matrices `m4`, `m13`, `m2`, `m5`, `t1`, `t2`, `m3`** re-run on
  base / lane / fix / node: every probe is lane-or-better. `m4` and `m13` are
  byte-for-byte the lane's answers; `m2`, `m5`, `t1`, `t2` and `m3` improve as
  tabled above; nothing regressed against the lane.

#### Gates

`check-loc-budget` · `check-func-budget` (both bare AND with
`LOC_GATE_BASE=b08dd4589c`, `origin/main` at the time of the run: "no unallowed
growth in 30 changed src files, net -657 LOC") · `check-coercion-sites` ·
`check:oracle-ratchet` ·
`check:dead-exports` · `check:speculative-rollback` · `check:stack-balance` ·
`check:codegen-fallbacks` · `check:any-box-sites` · TS7 `--noEmit` · `lint` —
all exit 0, each run bare with its status read directly. No growth grant needed.

### Review round 1 — reviewer verdict, and the round-2 residual (2026-09-05, Fable)

A single Opus reviewer attacked the round-1 commit (415184a693) against the
pre-fix lane, base and node. The declaration-order pass and the `HOST_HAS_VALUE`
bit checked out: bit 7 is read only on the existing-key arm of the descriptor
runtime, a fresh key's descriptor is unchanged from base, and every collision
probe (method↔field both orders, runtime↔folded keys, split getter/setter halves
with a method between, setter-only pairs) answers node. `wasi` and the JS-host
target are byte-identical to the lane on six class programs. Pins 45/45 and the
r3 pins 225/225 on node 22 and node 25.

**One real regression against the LANE (not against main) — left in, recorded
here for round 2.** The compiled-body gate `compiledBodyReadsThis` answers
`undefined` when the half's funcMap body is still empty, and it is empty for
every class nested inside a function, arrow or method, because
`emitClassStaticSidecar` runs at ClassDefinitionEvaluation while the enclosing
function is still being compiled. So every runtime-keyed static *accessor* on a
nested class is silently declined (the method half still installs). Minimal
repro, standalone:

```js
let x = 0;
export function probeH() {
  class H { static get [x || "k"]() { return 23; } }
  const v = H[x || "k"]; return v === undefined ? -1 : v;
}
// node 23 · base -1 · r4 lane 23 · round 1 -1
```

Six placements of the same getter: top-level class and top-level if-block class
keep the lane's answer; class inside an arrow / a function declaration / a
static method / the probe function itself all revert to base's `-1`. The fix
tree's binaries for those programs are sha256-identical to BASE — the sidecar
disappears rather than degrading. Not a regression versus `main` (base answers
`-1` too), no throw, no diagnostic, and the 783-row control is unchanged at 246
non-pass, which is why it ships; but it gives back part of what r4 bought.

**Round 2 (not done — wind-down).** Make the gate
`readsThis === false || (readsThis === undefined && syntacticallyReceiverFree(half))`,
where the syntactic walker is the HARDENED one round 1 measured and discarded
(descends into nested class-likes; counts `this` in a nested function-like's
computed name, in parameter defaults and computed keys; anything
`genBodyReferencesThis` skips but `methodBodyReadsThis` would flag counts as
receiver-reading). That keeps t1.js (nested class whose static field initializer
reads `this`) at base's `-1` with no trap, and restores the nested-class installs.
Before shipping it, measure the walker against every nested-class shape
(`this` in a nested arrow, in a default parameter, in a computed key of a nested
member, via `arguments`, in a nested class's static block / field / method,
`super.x`, `eval`) and confirm `compiledBodyReadsThis` agrees once the enclosing
function has finished compiling — a disagreement in the unsafe direction is a
decline, never an install. Pin h3/h4/g1/d1-style shapes in
`tests/issue-5318-r4-computed-accessor-keys.test.ts` (today every class in that
file is lexically top-level, which is why the suite did not catch this). A
round-2 agent was dispatched twice on 2026-09-05 and did not finish: the first
launch died with a container restart, the second was stopped at wind-down; its
worktree `wf_28a520bf-7c3-1` holds only the merge commit.

## 2026-09-05 r2 implementation (Opus)

Worktree `/home/user/js2/.claude/worktrees/wf_eb120fff-87d-2`, branch
`worktree-wf_eb120fff-87d-2`, spawned at `c9a8b48616` (= `origin/main`; the r5
plan above was copied in from the lead's working copy, it was not yet on main).
Base tree for every A/B is `git archive origin/main` (`c9a8b48616`) unpacked in
`.tmp/base`, with its own compiler + runtime bundles and its own quickjs eval
adapter. Probe harness `.tmp/w5/5318/multi.mts` (three columns: node, base,
lane), byte-identity harness `.tmp/w5/5318/bytes.mts`. Node 22.22.2 is the local
runtime; the oracle column and every "node:" number below is **node 25.9.0**
(`/home/user/js2/.tmp/wrap/node25/.../node`), which is also CI's version. Rows
are `npx tsx scripts/run-test262-paths.mts --isolate <list> --standalone`,
`COMPILER_POOL_SIZE=1` (the box was carrying three other lanes at load 12-17
throughout; pool 2 was not affordable).

Two commits, one per plan step.

### Step 1 — the tri-state gate (commit `23b1092cf3`)

`staticAccessorHalfIsReceiverFree` is now
`readsThis === false || (readsThis === undefined && syntacticallyReceiverFree(half))`.

The round-1 give-back is confirmed, not assumed: `compiledBodyReadsThis` answers
`undefined` — a decline — for every class nested in a function, arrow or method,
because `emitClassStaticSidecar` runs at ClassDefinitionEvaluation while the
enclosing function is still compiling and the half's funcMap body is still
empty.

The syntactic fallback is deliberately blunt: any `this`, `super`,
`new.target`/`import.meta`, or an identifier spelled `arguments` or `eval`,
ANYWHERE in the half's parameters or body — inside nested classes, inside nested
function bodies, in their computed keys and parameter defaults — makes the half
receiver-reading. It never stops descending, which is the one thing
`genBodyReferencesThis` got wrong (it halts at `ts.isClassLike`, which is how r4
installed a half that trapped). A compiled `true` still always wins.

Acceptance (a), measured 2026-09-05 20:0x UTC:

| probe | node | base | this tree |
|---|---|---|---|
| h3 `probeH` | 23 | -1 | **23** |
| h4 `probeTopLevel` / `probeIfBlock` | 23 | 23 | 23 |
| h4 `probeArrow` / `probeFnDecl` / `probeStaticMethod` / `probeInline` | 23 | -1 | **23** |
| g1 `probeFnMixed` | 23 | -1 | **23** |
| g1 `probeFnMixedMethod` (static method half) | 11 | 11 | 11 |
| d1 `probeHoist` | 23 | -1 | **23** |

**Trap safety — the walker checked against the compiled gate, not asserted.**
Each receiver-reading shape was written twice: nested (where the walker decides)
and as a TOP-LEVEL class (where `compiledBodyReadsThis` decides, and which this
change does not touch). Comparing the two answers:

| shape inside the half | compiled gate (top-level twin) | walker (nested) |
|---|---|---|
| nested class static field reads `this` | declines | declines |
| `this` in a nested arrow | declines | declines |
| `this` in a nested computed key | declines | declines |
| nested class static block reads `this` | declines | declines |
| nested function's default parameter `= this` | **installs** | declines (safe) |
| `arguments` | **installs** | declines (safe) |
| nested class METHOD's own `this` | **installs** | declines (safe) |
| `eval("…")` | **installs** | declines (safe) |
| genuinely receiver-free nested class | installs | installs |

**ZERO disagreements in the unsafe direction** (walker "free" while the compiled
body reads local 0). Four in the safe direction, where the nested twin keeps
base's `-1`. `t1.js probeC2` stays `-1` and `probeCatch` confirms no throw — the
pin the review asked for. Six admitted shapes (free nested class, captured outer
local, captured parameter, `this`-free nested arrow, object-literal method,
nested `extends`, try/catch/throw) all answer node.

Acceptance (d): host and wasi are **byte-identical** to `origin/main` on all
seven probe programs; standalone is byte-identical on `a1.js` (a class program
with no runtime-keyed static accessor) and differs only on the six programs that
have one.

### Step 2 — object-literal evaluated-key accessors (commit `e080754756`)

Inventory first. Of the twelve `language/computed-property-names/**` rows the
plan named, only **one** is the evaluated-key install — the rest are a different
mechanism and are recorded below rather than attempted. Probing the shapes on
the checkout (`.tmp/w5/5318/o1.js`, `o2.js`, `o3.js`) isolated the defect: a
symbol-keyed DATA property, a symbol-keyed assignment, a symbol-keyed METHOD in
an object literal and a symbol-keyed getter on a CLASS prototype all already
worked; a symbol-keyed **getter in an object literal** did not.

Cause: `literals.ts`'s accessor pre-pass resolves each key to a compile-time
string and skipped anything it could not fold ("arbitrary computed key: out of
scope"). So the accessor installed nothing, the read answered `undefined`, and a
later `A[s] = v` quietly created a plain DATA property where the spec has an
accessor. No throw — a wrong answer.

The fix is the object-literal twin of r4's class mechanism, in a NEW subsystem
module `src/codegen/objlit-dynamic-accessors.ts`: each half evaluates its own key
at its own source position (which §13.2.5.5 wants anyway — `get [f()]` and
`set [f()]` call `f` twice) and installs itself alone, marking which half it
defines with bits 8/9 of the `__defineProperty_accessor` flag word so
§10.1.6.3 merges a sibling under the same evaluated key. On the JS-host lane the
same bits are ignored and the merge falls out of `Object.defineProperty`'s own
semantics: the runtime shim omits an absent `get`/`set` field from the
descriptor, so the existing half survives.

| probe | node | base | this tree |
|---|---|---|---|
| symbol-keyed getter (`A[s] === s`) | 1 | 0 | **1** |
| symbol-keyed setter (`calls`) | 1 | 0 | **1** |
| symbol-keyed get/set pair | 23 | 3 | **23** |
| runtime-string-keyed pair | 34 | 4 | **34** |
| string / numeric folding keys | 1 / 1 | 1 / 1 | 1 / 1 |
| duplicated folding key | 2 | 2 | 2 |
| each dynamic key evaluated once, in source order | 11 | (n/a) | 11 |

Rows, the whole `language/computed-property-names/**` directory (48 rows,
isolated, standalone):

| | pass | non-pass |
|---|---|---|
| base (`.tmp/base`, `c9a8b48616`) | 30 | 18 |
| this tree | **32** | **16** |

Set-diff of non-pass paths: `object/accessor/getter.js` and
`object/accessor/setter.js` flip fail → pass, **zero rows lost**.

On the default (JS-host) target the same six-row slice goes base 4 pass / 2 fail
→ **5 pass / 1 fail**: `setter.js` flips, and `getter.js` improves from
`undefined` to a wrong value (`101` instead of the Symbol) — the getter now runs
but the host bridge does not carry a Symbol return. Still a wrong answer, not a
new throw, and not a regression.

Order preservation: a literal whose accessor keys all fold is byte-identical to
`origin/main` on host, wasi AND standalone (`o4.js`, `a1.js`) — the flag-word
constant moved into the new module without changing its value.

### Control corpus — 773-row class sweep

The r4 section's 783-row list was not recoverable, so the corpus was
regenerated from its stated definition: the non-recursive rows of
`language/{statements,expressions}/class`, plus
`statements/class/{definition,subclass}` and `expressions/super`, UNION every
path named in this issue's own claim lists (which reach deeper directories —
`method-static/`, `elements/syntax/valid/`, `dstr/`, `arguments/`,
`name-binding/`, `strict-mode/`). That is **773 rows**, ten short of the r4
figure; the ten are not identifiable from the record, so this is a
regenerated corpus, not the same one, and its absolute number is not
comparable to r4's 246. `.tmp/w5/5318/control.txt` holds the list.

Isolated, standalone, `COMPILER_POOL_SIZE=1`, both trees, finished
2026-09-06 00:04 (base) and 02:16 (lane) UTC:

| | pass | fail | compile_error | non-pass |
|---|---|---|---|---|
| base (`.tmp/base`, `c9a8b48616`) | 497 | 257 | 19 | 276 |
| this tree | 497 | 257 | 19 | **276** |

**Set-diff of the non-pass PATHS: empty in both directions — zero rows lost
and zero rows gained.** Zero `compilation timeout` verdicts on either tree
(the runner's 120 s per-row budget held even at load 24), zero `ENOENT`, zero
"quickjs provider is not built" — the eval provider was rebuilt after the last
`src/` edit, per the r4 caveat. The 248 `cpn-class-*` rows in the corpus are
64 non-pass on BOTH trees, i.e. the 25 rows r4 flipped are all still flipped.

**Zero gained is the expected result and worth stating plainly: this corpus
cannot see step 1.** Every `cpn-class-*` file declares its class at TOP level,
where `compiledBodyReadsThis` already answered and round 1 was never wrong. The
shape step 1 restores — a class nested in a function, arrow or method — has no
row of its own in test262's class corpus, which is exactly why the round-1
give-back was invisible to it. Step 1's evidence is the probe matrix above and
the new pins; the control's job here is to show it costs nothing, and it
doesn't. Step 2's two flipped rows live in
`language/computed-property-names/**`, which is not part of this corpus and was
measured separately above.

### Pins

- `tests/issue-5318-r4-computed-accessor-keys.test.ts`: 45 → **72**, adding h3,
  h4's six placements, g1, d1, the nine-shape trap matrix, the "declined read is
  not a throw" probe and the six admitted shapes. **72/72 on node 22 AND node
  25.9.0**, single fork at `VITEST_FORK_MAX_OLD_SPACE_SIZE=4096`.
- `tests/issue-5318-r5-objlit-computed-accessor-keys.test.ts` (new): **12/12 on
  node 22 AND node 25.9.0** — the two flipped rows plus the node-parity matrix
  above.
- r3 pins (`issue-5195-es2015-class-r2`, `issue-5195-r3-heritage-check`,
  `issue-5195-r3-restricted-properties`, `issue-5195-r3-review`,
  `issue-5309-child-field-shadows-parent-method`,
  `issue-5312-uninitialised-field-reads-undefined`): **225/225**.

Every standalone control in both files asserts `result.imports` is `[]`.

### Gates

`check-loc-budget` · `check-func-budget` — both bare AND with
`LOC_GATE_BASE=c9a8b48616` ("no unallowed growth in 3 changed src files, net
+207 LOC") · `check-coercion-sites` · `check:oracle-ratchet` ·
`check:dead-exports` · `check:speculative-rollback` · `check:stack-balance` ·
`check:codegen-fallbacks` · `check:any-box-sites` · TS7 `--noEmit` · `lint` —
all exit 0, each run bare with its status read directly.

Two growth grants were needed and are in this issue's frontmatter with a dated
rationale: `src/codegen/literals.ts` (+25 LOC) and
`literals.ts::compileObjectLiteralWithAccessors` (+20 lines). Both are what
remains after moving the install into `objlit-dynamic-accessors.ts` — the gate
first reported +77 / +57, and the module extraction is what removed the
difference. `scripts/*-baseline.json` was not touched.

### Residuals, with their mechanisms

- **The syntactic fallback over-declines four measured shapes** (a nested
  function's default parameter, `arguments`, a nested class method's own `this`,
  `eval`). The compiled gate installs all four when the class is top-level, so
  the walker is strictly more conservative than it needs to be. Refining it means
  proving, syntactically, that a `this` belongs to a nested function's own
  binding — and the cost of getting that wrong is an uncatchable trap, not a
  wrong answer, which is why the blunt version ships. Pinned so the cost is
  visible.
- **`C[k] = v` still never reaches an installed static setter** (unchanged from
  r4). The class prototype/sidecar lookup arm is prepended into `__extern_get` /
  `__extern_get_idx` only (`class-proto-lookup.ts::fillClassProtoLookupArm`);
  there is no `__extern_set` twin, so a write through a runtime-keyed static
  setter is dropped. Measured: a nested class with `static set [k]` and
  `static get [m]` answers 100 where node answers 107 (base answers -1, since
  neither half was reachable at all). This is why
  `accessor-name-{inst,static}-computed-in.js` still fail.
- **A static FIELD still does not shadow the sidecar** (round-1 finding 3,
  unchanged): `class Q { static get [x||"k"]() { return 11; } static k = 7; }`
  answers 11 in both declaration orders where node answers 7. Closing it means
  widening the sidecar to static fields and resolving the mutable-slot
  duplication the module header excludes.
- **`getter.js` on the JS-HOST target** now runs the symbol-keyed getter but
  returns `101` instead of the Symbol — the host accessor bridge
  (`_markAccessorGetterReturn` / `_maybeWrapCallable` in `src/runtime.ts`) does
  not carry a Symbol return value. Standalone is correct; the host lane needs the
  return boxing fixed, which is not this lane's.
- **The other 16 `computed-property-names` non-pass rows, by mechanism:**
  - `Object.getOwnPropertyNames` / `getOwnPropertySymbols` on `C.prototype` or
    `C` — `class/method/{string,symbol}`, `class/static/method-{number,
    number-order,symbol-order}`, `basics/symbol`, `object/method/symbol`,
    `to-name-side-effects/class`. This is #5195 **cluster B** (the reflective
    own-property surface on the class object), which r4 also gave up on: it needs
    the reflective natives redirected, not just `__extern_get`.
  - `super` inside an object-literal method or accessor —
    `object/accessor/{getter-super,setter-super}`, `object/method/super`
    (all answer `"anull"`, a null home object). The super lane's, per the plan.
  - `object/method/number.js` — "illegal cast in `__module_init()`": a numeric
    computed METHOD key in an object literal. Not the accessor path; the cast is
    in the numeric-key method install and needs naming before it can be fixed.
  - Four generator rows (`class/method/{constructor-can-be-generator,generator}`,
    `class/static/generator-constructor`, `object/method/generator`) — they emit
    `env::__create_generator`, i.e. #2864's carrier. Gated, not claimed.
- **Not attempted this round, unchanged from r4:** the 30
  `subclass/builtin-objects/**` rows (#3371 NewTarget carrier), the generator
  rows (#2864), the 16 `dstr` rows, the `definition/*` descriptor cluster, the
  four `-assignment-expression-assignment` rows whose decline #5195's review set,
  and every row that would require ADDING a throw
  (`this-access-restriction*.js`, `name-binding/const.js`,
  `strict-mode/arguments-callee.js`) — no predicate was measured to the
  reassignment/shadowing/`eval` standard this pass, so none was started.

### Review round 2 (2026-09-06)

Worktree `/home/user/js2/.claude/worktrees/wf_fa92ba2a-1ac-1`, branch
`worktree-wf_fa92ba2a-1ac-1` = integration branch
`claude/es6-test262-standalone-g10c7u` (`22a6e4d51e`) with the r2 lane branch
`worktree-wf_eb120fff-87d-2` (`eb213c8822`) merged in, clean. Base tree for
every A/B stays `.tmp/rev5318r2/base` = `git archive origin/main`
(`c9a8b48616`), with its own bundles. "lane" = the r2 lane tree as reviewed;
"fix" = this tree. Oracle is node 25.9.0. Probe harness
`.tmp/rev5318r2/run.mts` (`npx tsx run.mts <tree> <standalone|host|wasi>
<file>`; the host column instantiates through `result.importObject`), reviewer
probes `.tmp/rev5318r2/p/*.mjs`, my own additions under
`<worktree>/.tmp/pr/z*.mjs`. `COMPILER_POOL_SIZE=1`, box load 12-17 throughout
(three other lanes).

#### F1 / F2 — FIXED: a later same-key member now overrides an evaluated-key accessor

Confirmed exactly as reported, on standalone AND on the JS-host target.

The mechanism, stated once: `compileObjectLiteralWithAccessors` emits every
data property and method through `__extern_set`, which is **[[Set]]** — under a
key that already carries a live accessor it runs the accessor (and with a
getter-only accessor does nothing at all) instead of replacing the property.
§13.2.5.5 PropertyDefinitionEvaluation uses **CreateDataPropertyOrThrow**,
which DEFINES. The difference is invisible until something has installed a real
accessor under that key earlier in the SAME literal, and only
`emitDynamicObjectLiteralAccessorHalf` can do that (a folded-key accessor is
paired at compile time and emitted once, and a duplicate folded key is resolved
by the pre-pass before any code is emitted). So the r2 lane created the
condition and the [[Set]] verb became observable.

**Fix.** `src/codegen/objlit-dynamic-accessors.ts` gains
`OBJLIT_DATA_DEFINE_FLAGS` (`computeRuntimeFlags(true, true, true, true)` =
`writable+enumerable+configurable`, with a value) and
`emitObjectLiteralDataStore`. `literals.ts` computes the source index of the
first dynamic-keyed accessor half and routes every member AFTER it through
`__defineProperty_value` instead of `__extern_set`; members before it, and
every literal with no such accessor, keep the legacy encoding untouched. If the
define helper is unreachable the router degrades to `__extern_set` rather than
dropping the member — no new throw is possible. Both native
(`object-runtime-descriptors.ts`) and host-shim `__defineProperty_value`
already implement the accessor→data conversion (clearing the stale `$get`/`$set`
slots / a full data descriptor through `Object.defineProperty`), so no runtime
change was needed.

Standalone (identical on wasi):

| probe | node | base | lane | fix |
|---|---|---|---|---|
| `d1 probeDataAfterAccessorSym` `{get [s](){1}, [s]:5}` | 5 | 5 | **1** | **5** |
| `d1 probeDataAfterAccessorStr` (runtime string key) | 5 | 5 | **1** | **5** |
| `d1 probeMethodAfterAccessor` (method after getter) | 7 | 7 | **1** | **7** |
| `c3 probeDataAfterAccessor` | 5 | 5 | **1** | **5** |
| `c3 probeAccessorAfterData` (data first, then getter) | 1 | **5** | 1 | 1 |
| `c3 probeDupGetter` / `probePairApart` / `probeKeyEvalOrder` | 2 / 320 / 111 | NaN / NaN / 0 | 2 / 320 / 111 | 2 / 320 / 111 |
| `z7 probeAccessorMethodAccessor` (get, method, get — same key) | 2 | −9 | (n/a) | **2** |

JS-host target, instantiated through `result.importObject`:

| probe | node | base | lane | fix |
|---|---|---|---|---|
| `g1 probeHost` | 5 | 5 | **99** (unreadable) | **5** |
| `f1 probeHostSym` | 5 | 5 | **NaN** | **5** |
| `f1 probeHostStr` | 5 | 5 | **NaN** | **5** |
| `z5 probeSetterRead` (`{set [k](v){}}`, write then read) | −1 | **7** | — | **−1** |

**Order preservation.** `e1.mjs` (a literal whose keys all fold) is
**byte-identical** base vs fix on all three targets — standalone
`ff4f0663…e056` / 139 620 B, host `cbe772fc…a59a` / 2 763 B, wasi
`54a1a689…133c` / 106 945 B. `result.imports` stayed `[]` on every standalone
compile in this section.

#### F4 — NOT a defect, and not what was measured

The claim was that the descriptor materialised for a runtime-keyed accessor
carries a `value` slot. It does not. Measured by OWN KEYS
(`.tmp/pr/z3.mjs`, `Object.keys(d)` scored 1/10/100/1000 for
get/set/enumerable/configurable): **node 1111, fix 1111** — exactly the four
accessor fields, no `value`.

What probe `c4 probeDescriptor` actually measured is the `in` operator. With
`d` statically typed as TypeScript's `PropertyDescriptor`, the compiler answers
a literal-key `in` from the TS TYPE, not from the runtime object. `.tmp/pr/z4.mjs`
on the **base** tree, standalone: `'value' in d` → **true**, the same key built
at runtime (`('val'+'ue') in d`) → **false**, `hasOwnProperty(d,'value')` →
**false**; node answers false to all three. And `.tmp/pr/z1.mjs probeDpAccessor`
— a plain `Object.defineProperty(o,'k',{get,…})`, no object literal, no dynamic
key — scores **1111 on base** as well.

So this is a pre-existing, unrelated `in`-operator defect (a literal-string
`in` on a statically-typed object is answered from the declared type), present
on `origin/main`, reachable without any part of #5318. Nothing was changed for
it here; it is recorded as a separate finding for its own issue. The lane's
`getOwnPropertyDescriptor` accessor entry is correct as it stands, and is now
pinned by own-keys rather than by `in`.

#### Recorded, not fixed (all pre-existing or wrong-on-both-trees)

- **`JSON.stringify` does not invoke a runtime-keyed getter.**
  `d1 probeJsonDyn` / `c4 probeJson`: node `{"q11":8}`, base `{}` (property
  absent), lane and fix `{"q11":null}`. Wrong on every tree; the lane changed
  *which* wrong answer. Not a regression of a working program.
- **`delete o[s]` does not remove a symbol-keyed dynamic accessor.**
  `c3 probeDeleteSym`: node 800, base NaN (nothing installed), lane and fix 809
  — the property survives the delete. Unchanged by this round.
- **A setter-only accessor's read does not surface as `undefined` on
  standalone.** `z6 probeAccessorMethodAccessor` in its original
  get/method/**set** form: node −1, base 2, fix NaN. This is the same
  `undefined`-representation gap as `z5 probeSetterRead`; the pin uses the
  get/method/**get** form instead, where the read is well defined.
- **Host target: a getter-only dynamic accessor read.** `z5
  probeGetterOnlyRead` — node 1, **base NaN, fix NaN**. Pre-existing on the
  host lane, untouched.
- **The folded-key twin `{get b(){1}, b:5}`** was not fixed: the byte-identity
  gate for literals whose keys all fold is the stronger constraint, and the
  define path cannot cover the folded case without changing those bytes. Left
  as-is, deliberately.

#### Verification

- `tests/issue-5318-r5-objlit-computed-accessor-keys.test.ts` — **19 passed**.
  New: five `[F1]` override pins on standalone (data-after-accessor by symbol
  key and by runtime string key, method-after-accessor, accessor-after-data,
  accessor/method/accessor), a **host-target** pin compiled for the default
  target and instantiated through `result.importObject`, and the descriptor
  own-keys pin that replaces the `in`-based F4 probe. Every standalone pin
  asserts `result.imports` is `[]`.
- `tests/issue-5318-r4-computed-accessor-keys.test.ts` — **72 passed**. The run
  also reports one vitest **worker RPC** error (`Timeout calling
  "onTaskUpdate"` / `ERR_IPC_CHANNEL_CLOSED`), reproducible on this box at load
  13-16 on 4 cores and originating inside vitest's reporter channel, not in any
  test. No test failed in any of four runs (node 22 ×2, node 25 ×2); adding the
  `--dangerouslyIgnoreUnhandledErrors` flag this issue's own plan prescribes for
  these pins makes the run exit 0.
- Both #5318 pin files were re-run on **node 25.9.0** (CI's version) as well as
  the local node 22.22.2: r5 19/19 exit 0, r4 72/72.
- r3 pins, in batches of three: `issue-5195-es2015-class-r2` +
  `issue-5195-r3-heritage-check` + `issue-5195-r3-restricted-properties` →
  **96 passed**; `issue-5195-r3-review` + `issue-5309-…` + `issue-5312-…` →
  **129 passed**. All at `VITEST_FORK_MAX_OLD_SPACE_SIZE=4096 --pool=forks
  --poolOptions.forks.singleFork`, and re-run green on node 25 (96 / 129).
- Gates, run bare and chained: `check-loc-budget`, `check-func-budget`,
  `check-coercion-sites`, `check:oracle-ratchet`, `check:dead-exports`,
  `check:speculative-rollback`, `check:stack-balance`,
  `check:codegen-fallbacks`, `check:any-box-sites`, TS7 `typecheck`, `lint` —
  **all exit 0**.
- **`LOC_GATE_BASE=$(git rev-parse origin/main)` fails, and not on this
  change.** It reports `src/codegen/expressions/call-tail-dispatch.ts: 2258 >
  2252 (+6)` and the matching `compileTailDispatch` function-budget breach.
  This tree has **no commit touching that file**; `origin/main` advanced from
  `22a6e4d51e` to `efa9e76f07` after the branch point and refreshed the
  baseline underneath it. Reverting my three edited files and re-running the
  same command reproduces the identical failure, so it is integration-branch
  drift that a `git merge origin/main` resolves — it is not a stranded grant of
  this change-set, and no allowance for that file was added here.

#### Rows

`language/computed-property-names/**`, all 48 rows, `--isolate --standalone`,
`COMPILER_POOL_SIZE=2`:

| | pass | fail | compile_error | non-pass |
|---|---|---|---|---|
| base (`.tmp/rev5318r2/base`, `c9a8b48616`), re-run here | 30 | 14 | 4 | 18 |
| lane (r2 record) | 32 | — | — | 16 |
| **fix** | **32** | 12 | 4 | **16** |

**Set-diff of the non-pass PATHS, base vs fix: zero lost, and exactly two
gained** — `object/accessor/getter.js` and `object/accessor/setter.js`,
i.e. the same two rows the r2 lane flipped, still flipped after the F1/F2
change. The 12-row `object/**` subfamily is a subset of this run: 6 pass, 6
non-pass (`accessor/{getter,setter}-super`, `method/{generator,number,super,symbol}`)
— all four mechanisms already named in the r2 record (super home object,
numeric-key method cast, #2864 generators).

### Review round 2 (2026-09-06) — the round-3 fix lane

Worktree `/home/user/js2/.claude/worktrees/wf_a3d774b3-5df-1`, branch
`worktree-wf_a3d774b3-5df-1` = the integration branch
`claude/es6-test262-standalone-g10c7u` (`b374fcdc5a`) with the round-2 fix
branch `worktree-wf_fa92ba2a-1ac-1` (`dfcde0820d`, which already contains the
r5 lane `worktree-wf_eb120fff-87d-2`) merged in — clean merge, no conflict.
Trees compared throughout: **base** `.tmp/rev5318r2/base` (`git archive`
`c9a8b48616`) · **pre** the r5 lane before any review fix
(`wf_eb120fff-87d-2`) · **r2** the round-2 fix (`wf_fa92ba2a-1ac-1`) · **fix**
this tree. Oracle node 22.22.2; the vitest pins additionally run on node 25.9.0.

**Harness correction, and it is load-bearing.** The reviewer's
`.tmp/rev5318r3/run.mts` instantiates the JS-host target with
`result.importObject` but never calls the documented
`result.importObject.__setInstance(instance)` (`src/index.ts` §CompileResult).
Without that call the host object sidecars never see the instance and the whole
open-object model is dead on that lane: on **base**, `{...src}` copies nothing,
`{ m() {} }.m` is not a function, and `{a:1,[k]:2,c(){}}` sums to `NaN`. Every
host number below was therefore re-measured through `.tmp/run2.mts`, which is
the reviewer's script plus that one line; `runHostTarget` in the pin file got
the same fix. On the corrected harness base reproduces the reviewer's reported
values (e.g. `sp.mjs` = 5), so the two runs are comparable.

#### R1 — FIXED: a non-computed `__proto__` after an evaluated-key accessor

§B.3.1 `__proto__` in an object initializer is not a property definition; it
runs `[[SetPrototypeOf]]`. The native lanes have a dedicated arm for it, but the
JS-host lane has no `__object_setPrototypeOf` and relied on `__extern_set`
reaching the host object's own `__proto__` setter. The round-2 define switch
routed it to `__defineProperty_value`, which made an own enumerable
`'__proto__'` data property instead. Fix: `storeMember(i)` now exempts a
**PropertyAssignment with a non-computed key spelled `__proto__`** from the
define route (`isAnnexBProtoKey`); a computed `[k]: v`, a shorthand
`{ __proto__ }` and a `__proto__()` method all keep it, because §B.3.1 is
syntactic.

`p/zpin.mjs`, score = `getPrototypeOf(o)===p ? 1` + `hasOwn('__proto__') ? 10`
(the `null` and shorthand rows score the own-property bit only):

| probe | target | base | r2 | **fix** | node |
|---|---|---|---|---|---|
| `probeProtoIdentAfterAcc` | host | 0 | **10** | **0** | 1 |
| `probeProtoStrAfterAcc` | host | 0 | **10** | **0** | 1 |
| `probeProtoNullAfterAcc` | host | 0 | **10** | **0** | 0 |
| `probeProtoComputedAfterAcc` | host | 0 | 10 | 10 | 10 |
| `probeProtoShorthandAfterAcc` | host | 0 | 10 | 10 | 10 |
| all five | standalone | 10 | 10 | 10 | 1/1/0/10/10 |

So: the round-2 regression is gone (host is back to base for the three §B.3.1
forms), and the two rows round-2 legitimately IMPROVED (computed key, shorthand
— both `0 → 10`, matching node) are kept. The host lane still answers `0` rather
than node's `1` for the identifier/string forms: its `__proto__` write does not
make `getPrototypeOf(o)` identical to `p`. That is **base** behaviour, unchanged
by either round, and out of scope here. Standalone answers `10` for every form —
also pre-existing on base, recorded and not widened.

The whole-file reviewer probes agree: `pm.mjs` host `0 / 0 / 10 / 0` (base /
pre / r2 / fix, node 1); `pm2.mjs` host `probeProtoStrKeyAfterAcc`
`0 / 0 / 10 / 0`, `probeProtoComputedAfterAcc` `0 / 0 / 10 / 10` (node 10);
`proto.mjs` host `probeProtoNullAfterAcc` `1 / 1 / 0 / 1` (node 1).

#### R2 — FIXED: a spread after a same-key evaluated-key accessor

§13.2.5.5 lowers `...src` through §7.3.25 CopyDataProperties, which uses
CreateDataProperty — it DEFINES. `__object_assign` is [[Set]], so over the
getter-only accessor the literal had just installed under the same key it threw
(`Cannot set property sb of #<Object> which has only a getter` on the host, a
raw `WebAssembly.Exception` on standalone/wasi). Fix: when a spread follows the
`firstDynAccIdx` boundary, `__object_assign` merges into a **scratch plain
object** first — so nullish sources, primitives, proxies and source getters keep
exactly the semantics `__object_assign` defines, and a source getter still runs
once through [[Get]] — and the scratch object is then re-landed on the literal
key-by-key with `__defineProperty_value` (`emitObjectLiteralDefineCopy`,
strings via `__object_keys`, then own symbols screened by
`__propertyIsEnumerable`).

| probe | target | base | pre | r2 | **fix** | node |
|---|---|---|---|---|---|---|
| `sp.mjs::probeSpreadSameKeyCaught` | host | 5 | 900 | 900 | **5** | 5 |
| `misc.mjs::probeSpreadSameKey` | host | 5 | THREW | THREW | **5** | 5 |
| `x2.mjs::probeSpreadSameKey2` | host | — | — | THREW | **5** | 5 |
| `sp.mjs::probeSpreadSameKeyCaught` | standalone | — | — | 900 | **5** | 5 |
| `misc.mjs::probeSpreadSameKey` | standalone | — | — | THREW | **5** | 5 |
| `x2.mjs::probeSpreadSameKey2` | standalone | — | — | THREW | **5** | 5 |
| `sp.mjs::probeSpreadSameKeyCaught` | wasi | — | — | 900 | **5** | 5 |
| `misc.mjs::probeSpreadSameKey` | wasi | — | — | THREW | **5** | 5 |
| `zpin::probeSpreadSourceGetterOnce` | host / standalone | — | — | THREW | **11** | 11 |
| `zpin::probeSpreadBeforeAcc` | host / standalone | 11 | — | 111 | **111** | 111 |

`probeSpreadSourceGetterOnce` = `(o.sb === 5) + 10 × callCount`, so `11` is the
proof the source getter ran exactly once. `probeSpreadBeforeAcc` is the
before-the-boundary control: base `11` (no accessor was installed at all — the
r5 defect), `111` on r2 and on fix, i.e. unchanged by this round.

#### Nothing else moved

The whole reviewer probe set (`bid, hm, key, misc, noobj, pm, pm2, proto,
shape, sp, x2`) was re-run on **all three targets** on the r2 tree and on this
tree. Every probe answers identically except the rows in the two tables above.
`x2.mjs` does not instantiate on wasi (`Import #0 module="env"`) on both trees.

**Byte identity vs the r2 tree**, `BYTES=only` (sha256 + length) on host,
standalone and wasi: `zb_e1.mjs` (an all-folded accessor literal incl. a folded
`__proto__`), `zb_spread.mjs` (`{...a,...b}` and `{x:1,...a}` — spread-only, no
accessor), `bid.mjs` and `noobj.mjs` — **identical on every target** (e.g.
standalone `zb_e1` `25f859fc…` len 140569 on both; `zb_spread` `42779480…` len
135723 on both). `zb_e1` does not compile on wasi on either tree (0 bytes, pre-
existing).

#### Rows

`language/computed-property-names/**` (48) + the 13 rows directly under
`language/expressions/object/` whose source names `__proto__` or object-spread
(`__proto__-*.js`, `computed-__proto__.js`, `object-spread-proxy-*.js`) = 61,
`--isolate --standalone`, `COMPILER_POOL_SIZE=2`:

| | pass | fail | compile_error | non-pass |
|---|---|---|---|---|
| r2 (`wf_fa92ba2a-1ac-1`) | 42 | 15 | 4 | 19 |
| **fix** | **42** | 15 | 4 | **19** |

**Set-diff of the non-pass PATHS, r2 vs fix: EMPTY in both directions** — the
19 paths are byte-identical lists (`diff` exit 0). Zero lost, zero gained.

The 13-row `expressions/object/` subfamily was additionally run on **base**:
10 pass / 3 fail (`__proto__-fn-name`, `__proto__-poisoned-object-prototype`,
`computed-__proto__`) — the SAME three that fail on r2 and on fix, so this
round neither fixed nor broke a row there.

(The round-2 worktree had no usable `test262` tree — its per-entry symlink farm
pointed at a worktree that has since been deleted, so the first two attempts
reported `ENOENT` for every row. `test`/`harness` were repointed at the shared
checkout before the run that produced the numbers above.)

#### Gates

`check-loc-budget` / `check-func-budget` / `check-coercion-sites` /
`check:oracle-ratchet` / `check:dead-exports` all pass bare **and** with
`LOC_GATE_BASE=$(git rev-parse origin/main)` = `78f1b2d03c`; the CI-base run
initially failed on a **stranded grant** — `src/codegen/expressions/calls-closures.ts`
`2699 → 2726 (+27)`, growth that arrives with the integration branch, not with
this fix — so the allowance is restated in this file's `loc-budget-allow`.
`check:speculative-rollback`, `check:stack-balance`, `check:codegen-fallbacks`,
`check:any-box-sites`, TS7 `--noEmit`, `npm run lint` and `prettier --check` all
clean.

**Integration note (2026-09-06, PR #5688).** With #5350 r1 on the same branch
(a `__proto__:` literal is now a dynamic-proto receiver), the standalone
`__proto__`-after-dynamic-accessor pins moved 10 → 11: the prototype link is
now real (node's 1), while `Object.prototype.hasOwnProperty.call(o, '__proto__')`
still answers true on such an object — measured identical on a plain
`{ a: 1, __proto__: p }` with no accessor, so it is a pre-existing
`__hasOwnProperty` gap over the `$Object` proto entry (gopd already answers
`undefined`, `Object.keys` already excludes it). Residual, owner: the object
runtime's own-key predicate; the pins were re-set to 11 in the PR.


### 2026-09-30 — definition cluster moved to #6767

The `language/statements/class/definition/**` descriptor cluster this file
listed as "not attempted" (the reflective own-property surface on the class
OBJECT, #5195 cluster B, plus the rows that need a definition-time throw)
moved to #6767, whose claim superseded this one's stale one. #6767 implemented
it on standalone — a per-class view of the declared statics answering the
object MOP, base-class `[[Prototype]]` reads, two heritage proofs — and took
the cluster from 1 to 10 passing of 19; its record names the mechanism of each
remaining row (same-name static/instance accessor slot collision,
%ThrowTypeError% on method values, runtime-keyed statics). This issue keeps the
computed-property-name work it actually did.

## Status check 2026-12-25 (#9516)

Back to `ready`: no open PR and no commit since 2026-09-30. The open points above are unchanged.
