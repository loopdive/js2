#!/usr/bin/env node
// scripts/gen-ir-adoption.mjs (#2145)
//
// Generate plan/log/ir-adoption.md from a single curated data source plus a
// from-source cross-check against the selector's IrFallbackReason union, so
// the table can no longer silently drift (e.g. a new rejection reason added
// to src/shared/contracts/ir-preparation-failure.ts without a matching row).
//
// Why curated data rather than pure source extraction: from-ast.ts dispatches
// node kinds through scattered `ts.isX()` guards, not a central switch, and
// the Status / Notes / Tracking columns are editorial judgements that cannot
// be machine-derived. So the per-kind rows live here as the source of truth;
// the deterministic-from-source guarantee is the selector-bucket cross-check.
//
// Usage:
//   node scripts/gen-ir-adoption.mjs            # write plan/log/ir-adoption.md
//   node scripts/gen-ir-adoption.mjs --check    # exit 1 if committed file is stale
//
// Wired as `pnpm run gen:ir-adoption` (write) and exercised by the quality CI
// job in --check mode.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as prettier from "prettier";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOC = join(ROOT, "plan/log/ir-adoption.md");
const REASONS_PATH = "src/shared/contracts/ir-preparation-failure.ts";
const REASONS_TS = join(ROOT, REASONS_PATH);
const CODEGEN_TS = join(ROOT, "src/codegen/index.ts");

// --- curated per-kind rows (source of truth) -------------------------------
// Each row: [kind, status, notes, tracking]. Pipe chars inside a cell must be
// written escaped (\|) exactly as they should render.
const SECTIONS = [
  {
    title: "Statements",
    rows: [
      [
        "`VariableStatement`",
        "mixed",
        "Initialized `let`/`const` plus function-local `var` proven free of hoisting, redeclaration, capture, and scope escape (#3783). Array-destructuring declarations DO claim (measured 2026-08-15, #3583). A UNION-typed annotation (`const y: string | null = …`) rejects at `vardecl-typenode:UnionType` regardless of what the body then does with it — that single gate, not the individual features, is what blocks the `??` / `x!` / `?.` / `null`-comparison rows below (#2949). Module-global `var` remains partial.",
        "#3783",
      ],
      [
        "`ExpressionStatement`",
        "mixed",
        "Calls, assignments, compound assigns (`y += x`) and pre/post `++ --` claim. VALUE-DISCARDING statements ADOPTED (#4459): `x + 1;`, `x;`, `1;`, `cond ? a : b;`, `-x;`, `a, b;` and `void e;` all claim and lower, at top level and inside loop / try body buffers — `lowerDiscardedExpression` already handled every one of those shapes for `return voidCall()`, so the gap was the STATEMENT-position gate alone. A discarded ternary emits `if.stmt` with one buffer per arm, so only the TAKEN arm evaluates. Residual, all mutating shapes with no dedicated arm (measured 2026-08-15): `o.x += 1;` / `a[i] += 1;` at `nontail-compound-or-binary-stmt`, chained `a = b = 1;` at `nontail-assign-nonprop-lhs`, `o.x++;` at `nontail-incdec-stmt`, and `new.target;` / a parenthesized arrow at `nontail-exprstmt-other`.",
        "#4459",
      ],
      [
        "`IfStatement`",
        "ir-owned",
        "Tail / early-return via block CFG; statement-`if` inside loop/try body buffers via `if.stmt` (#2952 slice 2).",
        "—",
      ],
      [
        "`ReturnStatement`",
        "ir-owned",
        "Must have an expression in Phase 1; `return;` (void) added in slice 14.",
        "#1228",
      ],
      [
        "`ForStatement`",
        "mixed",
        "Bare `for (;;)` and `for (init; ; incr)` ADOPTED (#3583): an omitted condition emits the constant-`true` cond buffer directly, byte-identical to the already-claimed `for (; true; )`. A function ENDING in a `for` is ADOPTED too (#5165 S1) — void functions fall out into the implicit empty return, non-void ones need `loopNeverFallsThrough` (no falsifiable condition AND no `break` binding this loop, scanned with nesting respected). Residual: a tail-position non-void loop that CAN complete normally (e.g. `while (true) { if (x) return 1; break; }`) stays legacy at `tail-loop-falls-through` — emitting `unreachable` there would trap where JS returns `undefined`.",
        "#2952, #5165",
      ],
      [
        "`ForOfStatement`",
        "mixed",
        "Array iteration claims, over NESTED arrays too (#5166, 2026-08-29): a `number[][]` / `string[][]` / `any[][]` / `Uint8Array[]` iterable now resolves, because `resolvePositionType` carries a vec-typed element as a CONCRETE ref to the inner vec struct — legacy `resolveWasmType`\u2019s own carrier — and `prepared-vector-support.ts` accepts that element. An ARRAY-PATTERN head (`for (const [p, q] of m)`) claims with it (#4470): leaves bind per iteration from the element slot, each a bounds-checked read whose out-of-bounds value is the element ZERO, matching legacy exactly. Residual, all soft: OBJECT-pattern heads (`forof-head-object-pattern` \u2014 the element slot carries a `val`, not an `IrType.object`), array patterns with defaults / rest / nesting (`forof-head-pattern-complex`), a pattern head whose row leaf is not f64/i32 (a `string[][]` leaf is an externref whose `.length` is a separate hard error), an OBJECT element type (`{ v: number }[][]` at `resolve`), and the LOCAL `number[][]` annotation arm (`vardecl-typenode:ArrayType`, `isPhase1TypeNode`).",
        "#3518, #4470, #5166",
      ],
      [
        "`WhileStatement`",
        "ir-owned",
        "Includes a function ENDING in a `while` (#5165 S1) — same `loopNeverFallsThrough` proof as `ForStatement`.",
        "#5165",
      ],
      [
        "`TryStatement`",
        "mixed",
        "`try`/`finally`, `try`/`catch`/`finally`, a `try`/`catch` assigning an outer local, and a catch clause with NO binding all claim (measured 2026-08-15 #3583; re-measured 2026-08-29 #5165). A `return` inside a finally-LESS `try` or `catch` is ADOPTED (#5165 S2) — a Wasm `return` is not intercepted by an exception handler, so it leaves the function exactly as JS does. A function ENDING in a `try` is ADOPTED too (#5165 S3): void falls out into the implicit empty return, non-void needs every path (try block, catch block) to terminate. Residual: a `return` that would cross a `finally` stays legacy at `body-return-context` (#5165 S4 — it needs the value-stash + inlined-finally machinery), as does a non-void tail try that can fall out (`tail-try-falls-through`) and a destructuring catch param.",
        "#2952, #5165",
      ],
      ["`ThrowStatement`", "ir-owned", "—", "—"],
      ["`Block`", "ir-owned", "Plain statement lists; scope handling via LowerCtx.", "—"],
      [
        "`SwitchStatement`",
        "mixed",
        "Numeric-literal case tests claimed via the `switch` IR instr (block-per-case ladder; eq-chain dispatch, `br_table` for dense-int i32 discs; fallthrough + mid-position `default` + break/continue interplay — #2952 slice 4). String-literal tests claimed too: a `string.eq` chain resolves the disc to a clause index that feeds the same ladder (slice 6b). A function ENDING in a switch claims when every clause terminates and a `default` covers no-match, or when the function is void (slice 6a). Non-literal tests, MIXED numeric/string sets, and discs whose IR carrier is not the string carrier (indexed reads off a string array) stay legacy.",
        "#2952",
      ],
      [
        "`BreakStatement`",
        "mixed",
        "Unlabeled `break` binds the nearest loop OR switch (`breakTargetLabel`, #2952 slice 4); labeled break targets labeled loops (slice 3), labeled switches and labeled non-loop blocks (`labeled.block`, slice 4) — all via `br.label` + the lowering-time depth resolver, including labeled for-in (slice 6c).",
        "#2952",
      ],
      [
        "`ContinueStatement`",
        "mixed",
        "Unlabeled `continue` claimed (dedicated continue-target frame per loop shape) and keeps binding the nearest LOOP even through switch frames (§14.8 vs §14.9 split, #2952 slice 4); labeled continue via the label→loopLabel resolution (slice 3).",
        "#2952",
      ],
      [
        "`DoStatement`",
        "mixed",
        "Post-test loop claimed (reuses `while.loop` + `postCond`); unlabeled break/continue bodies claimed since slice 2; labeled since slice 3; a function ENDING in a `do … while` claimed since #5165 S1.",
        "#2952, #5165",
      ],
      [
        "`LabeledStatement`",
        "mixed",
        "Labeled LOOPS claimed via the loop's own `loopLabel` (+ IteratorClose on crossing branches, #2952 slice 3); labeled switches alias the switch's `breakLabel`; other labeled statements claim via the break-only `labeled.block` frame (slice 4); labeled for-in joins them through the same `pendingLoopLabel` path (slice 6c).",
        "#2952",
      ],
      [
        "`ForInStatement`",
        "mixed",
        "Non-fast dynamic `for (var id in receiver)` claims via existing `for.loop` plus #2964 snapshot/liveness helpers (#2952 slice 5). Slice 6c widens it: the body may READ the head key (bound `asType: string` on the host-externref string carrier) and the loop may be labeled. Fast `$AnyValue`, typed receivers, wider heads, head WRITES/captures/redeclarations, and native-strings lanes stay direct.",
        "#2952",
      ],
      [
        "`ClassDeclaration`",
        "mixed",
        "Supported top-level constructors/methods/accessors prepare once; wider nested/class-expression families remain incremental. Measured 2026-08-15 (#3583): a class with a ctor + instance method + getter + setter claims end-to-end. NESTED classes measured 2026-08-15 (#3522): a bounded ordinary class inside a function claims with an explicit OR an implicit constructor, in both the declaration and the exact `const C = class {…}` expression form, and any number of them per function (two and three both claim). Re-measured 2026-08-15 on 793b5c0e (#3522): instance GET/SET ACCESSORS are now ordinary members of that family, so a nested class with a method + getter, a getter/setter pair reading and writing `this`, or an explicit ctor + getter over a field all claim the whole owner; previously ONE accessor withdrew the enclosing function plus every member. Re-measured 2026-08-16 on 49df493a (#3522): INITIALIZED instance fields are now ordinary members of that family too, with an explicit OR an implicit constructor and in both the declaration and `const C = class {…}` expression forms, so a nested class carrying `p: number = 40` claims the whole owner (`legacy=1 ir=0` before, `legacy=0 ir=3` after, identical on gc and standalone); the field initializer runs in the class's own `_init` in source order, before the constructor body. Residual nested rejects are per-class member SHAPE, not cardinality: a static member, a static accessor, a STATIC field (its initializer runs at class-definition time in the containing frame), a computed accessor name, a field initializer carrying a CALL EDGE (the field's support unit and the constructor terminal that runs it have different owners, so the call is planned twice), heritage, no callable member, a `let`-bound class expression, or a member capturing the enclosing frame each keep the whole owner direct at `body-shape-rejected`. Top-level class EXPRESSIONS still reject at `expr-new-module-binding-callee` (module-global binding ABI, deferred). Re-owned from #1370 (`done`) to #3522, which carries the remaining class-family scope.",
        "#3522",
      ],
      ["`ImportDeclaration`", "deferred", "Module-level concern, not function-body.", "—"],
      ["`ExportDeclaration`", "deferred", "Module-level concern.", "—"],
      ["`ExportAssignment`", "deferred", "Module-level concern.", "—"],
    ],
  },
  {
    title: "Expressions",
    rows: [
      ["`Identifier`", "ir-owned", "Local + param resolution via LowerCtx.", "—"],
      ["`NumericLiteral`", "ir-owned", "f64 / i32 per type hint.", "—"],
      ["`StringLiteral`", "ir-owned", "`nativeStrings` and host-string both supported.", "—"],
      ["`NoSubstitutionTemplateLiteral`", "ir-owned", "Treated as `StringLiteral`.", "—"],
      [
        "`TemplateExpression`",
        "mixed",
        'STRING, NUMERIC and BOOLEAN substitutions claim in all three lanes — host, `nativeStrings`, standalone. Numeric lowers through the `IR_NUMBER_TO_STRING_FN` provider (#4467, measured 2026-08-15; special values `-0`/`NaN`/`±Infinity`/`1e21`/`1e-7` pinned against node); boolean lowers to the §7.1.17 `"true"`/`"false"` spellings, distinguished from an i32-carried number by the IR boolean BRAND (#4503, measured 2026-08-15 — the brand, not a formatter, was the unblocker, and an unbranded i32 the checker proves boolean demotes rather than printing a number). Still `mixed`: object/`any` substitutions reject at `template-substitution-unsupported` pending a ToPrimitive walk the IR does not own. Re-owned from #1374 (`done`).',
        "#3518",
      ],
      ["`TrueKeyword` / `FalseKeyword`", "ir-owned", "—", "—"],
      [
        "`NullKeyword`",
        "mixed",
        "The blocker is the UNION-TYPED OPERAND, not `null` itself (measured 2026-08-15, #3583): `const y: string | null = x; return 1;` — no null comparison at all — already rejects at `vardecl-typenode:UnionType`, and a `string | null` PARAM rejects at `param-type-not-resolvable`. Separately, bare `null` in a non-reference (f64) context demotes at build with `nullish-value-unsupported`. Re-owned from wont-fix #1131 to #2949, whose dynamic/union value representation is the actual unblocker.",
        "#2949",
      ],
      [
        "`ThisKeyword`",
        "mixed",
        "`this` inside a claimed method body claims (measured 2026-08-15, #3583). Top-level `this` rejects (`unattributed-arm:helper-internal`). Re-owned from #1370 (`done`).",
        "#3522",
      ],
      ["`RegularExpressionLiteral`", "ir-owned", "Dispatches to dual RegExp backend.", "—"],
      [
        "`BinaryExpression`",
        "mixed",
        "Arithmetic / comparison / `&& \\|\\|` / bitwise lowered, as are `%` and `instanceof` (measured 2026-08-15, #3583). CORRECTED AGAIN (measured 2026-08-28/29, #5164): `**` is NOT rejecting — #4787 landed its bounded exact-numeric gate and `math.pow` lowering, so the note above it was stale for a second time. The COMMA operator now claims in value position for a PURE left operand and in a `for` incrementor (#5164 S1/S2); a MUTATING value-position operand (`(a = 1, b)`) still rejects at `expr-binary-op-,`, needing the statement-arm assignment bookkeeping in value position. `in` claims ONLY the bounded dynamic lane — a non-fast dynamic externref receiver on a host-string carrier, probed through `__extern_has` (#5164 S3); every static-fold route (checker property folds, #3920 presence bits, the #4222/#4491 overlay+hole index routes, #4765 escaped receivers, #2617 Proxy slot overrides, the `#x in o` private brand) still rejects at `expr-binary-op-in`. `??` is gated by the union-typed operand (see `NullKeyword`), not by `??` itself.",
        "#2949",
      ],
      [
        "`PrefixUnaryExpression`",
        "mixed",
        'CORRECTED (measured 2026-08-15, #3583): `-`, `+`, `!`, `++`, `--` AND `~` (incl. the `~~x` truncation idiom) all lower — the old "`~` partial" note was stale. `typeof` is its own row (`TypeOfExpression`) and is not a residual here. Promotion candidate pending a complete operator/operand-type sweep. Re-owned from wont-fix #1131.',
        "#3518",
      ],
      ["`PostfixUnaryExpression`", "ir-owned", "`++`, `--`.", "—"],
      ["`ConditionalExpression`", "ir-owned", "Ternary.", "—"],
      ["`ParenthesizedExpression`", "ir-owned", "Pass-through.", "—"],
      [
        "`CallExpression`",
        "mixed",
        "Direct calls to claimed funcs work; `Math.floor` / `Math.pow` and the rest of the whitelisted external surface claim (measured 2026-08-15, #3583). Optional `?.()` rejects at `param-type-not-resolvable` — the union-typed callee, same root gate as the other optional-chaining rows. Re-owned from #1371 (`done`) to #2949.",
        "#2949",
      ],
      [
        "`NewExpression`",
        "mixed",
        "Supported local WasmGC class construction calls an AST-free `_new` wrapper whose source-owned `_init` body is IR-lowered; arbitrary `new` remains host-bound.",
        "#3522",
      ],
      [
        "`PropertyAccessExpression`",
        "mixed",
        "Object / closure / string / vec / extern receivers claim. Optional `?.` rejects at the union-typed receiver (`vardecl-typenode:UnionType`), not at `?.` — measured 2026-08-15 (#3583). Re-owned from #1374 (`done`) to #2949.",
        "#2949",
      ],
      [
        "`ElementAccessExpression`",
        "mixed",
        'Numeric index, VARIABLE index (`a[i]`) and string-literal key on an object all claim — measured 2026-08-15 (#3583); the old "other arg shapes throw" was stale on the variable-index case. Residual: `s[i]` on a string demotes at build (`element-access-unsupported`), and a `Record<string, …>` receiver rejects at resolve (`type-resolution-unsupported`). Re-owned from wont-fix #1131.',
        "#2949",
      ],
      [
        "`ObjectLiteralExpression`",
        "mixed",
        'Non-empty `{ key: val, … }` and SHORTHAND `{ a }` lower (measured 2026-08-15, #3583). Empty `{}` claims only when INERT — an un-annotated local binding that is never referenced (#4471). A fieldless `object.new` lowers fine; what fails is any USE, since a zero-field shape serves no field access. The failing uses (property read/write, flow into a `dynamic` param, `typeof`, array element, `?:` test) fail identically for the non-empty claim, so they are the shared closed-object boundary, not an empty-specific one; the one empty-specific gap is a `{}` TypeNode, which `IrType.object` cannot express. Annotated `{}` bindings stay out — legacy gives those an open `$Object` or an expando-WIDENED struct. COMPUTED keys claim when they fold syntactically to a string — `{ ["a"]: v }`, ``{ [`a`]: v }``, `{ [0]: v }` and parenthesised wrappers (#4513, shared fold in `src/shared/property-key-fold.ts` so the selector and lowerer cannot drift). Keys needing a value environment still reject at `objectlit-computed-key`: `const k = "a"`, `Symbol.iterator`, template substitution, arithmetic — the selector takes a bare `SourceFile` and its scope is a name set, so it cannot reproduce legacy\'s `resolveConstantExpression`. Re-owned from wont-fix #1131.',
        "#3518",
      ],
      [
        "`ArrayLiteralExpression`",
        "mixed",
        "Slice 12 + #1804 — fixed-length same-typed literals constructed via `vec.new_fixed`; the EMPTY literal `[]` also claims (measured 2026-08-15, #3583). Spread claims for statically-provable source lengths (#4487, see the `SpreadElement` row); sparse (`expr-arraylit-sparse`) and mixed-type (`expr-arraylit-mixed-primitive-family`) still reject. Re-owned from #1804 (`done`).",
        "#3518",
      ],
      [
        "`SpreadElement`",
        "mixed",
        "ARRAY-LITERAL spread now claims when every operand's element count is provable at compile time (#4487): an inline dense literal (`[...[1, 2], x]`) or a function-local `const` bound to a dense literal whose length is provably invariant. Those expand element-wise into #1804's `vec.new_fixed`, which is also what makes the result a COPY. Residual, under its own arm `expr-arraylit-spread-dynamic-source`: any RUNTIME-length source (parameter, call result, `let`, string/iterator protocol, an escaping or resized `const`) — `vec.new_fixed` takes a compile-time count and the IR has no dynamically-sized allocation node. Spread in a CALL still rejects at the surrounding argument/receiver gate (measured 2026-08-15, #3583). Re-owned from wont-fix #1131.",
        "#3518",
      ],
      [
        "`FunctionExpression`",
        "mixed",
        'CORRECTED (measured 2026-08-15, #3583): NAMED function expressions claim, including self-recursive ones (`const f = function fact(n) { … fact(n-1) }`) — the old "named function-expressions partial" note was stale. Anonymous function expressions claim too. Re-owned from wont-fix #1131 to #3522 (R3 closures).',
        "#3522",
      ],
      ["`ArrowFunction`", "mixed", "Same as `FunctionExpression`; measured claimed 2026-08-15 (#3583).", "#3522"],
      ["`TypeOfExpression`", "ir-owned", "Lowered to host import for externref values.", "—"],
      ["`VoidExpression`", "ir-owned", "`void 0` recognised.", "—"],
      ["`DeleteExpression`", "ir-owned", "—", "—"],
      [
        "`YieldExpression`",
        "mixed",
        "Generator support via integration.ts. Measured 2026-08-15 (#3583): a `function*` declaration rejects at `tail-unhandled:ExpressionStatement`, and a function CONSUMING a generator drops via `call-graph-closure` — so the residual is two-sided. Re-owned from wont-fix #1131.",
        "#3518",
      ],
      [
        "`AwaitExpression`",
        "deferred",
        "Async bodies rejected at the function level today; CPS lowering is the live workstream. Re-owned from #1373 (`done`) to #1373b (`in-progress`).",
        "#1373b",
      ],
      [
        "`AsExpression` / `TypeAssertion`",
        "ir-owned",
        "ADOPTED #3583. Type-erased wrappers (`x as T`, `<T>x`, `x satisfies T`) unwrap to the operand in BOTH `isPhase1Expr` (select.ts) and `lowerExpr` (from-ast.ts), so claim ⇔ lowering parity holds and the shape is exactly the operand's. Previously listed `direct-only` on the assumption they were already transparent — measurement (2026-08-15) showed every such shape rejecting at `expr-unhandled`; the pre-existing `isAsExpression` sites in select.ts are helper-local unwrappers, not the shape gate. Side finding: legacy direct codegen mis-compiles `<T>x` / `satisfies` (evaluates the operand as 0); the IR path is spec-correct — see the #3583 TODO list.",
        "#3583",
      ],
      [
        "`NonNullExpression` (`x!`)",
        "ir-owned",
        "ADOPTED #3583, same pass-through arms as `AsExpression`. Note that `x!` on a UNION-typed local still rejects — at `vardecl-typenode:UnionType`, i.e. the union local, not the `!` (#2949).",
        "#3583",
      ],
      ["`JsxElement` & JSX family", "deferred", "Out of scope.", "—"],
    ],
  },
  {
    title: "Declarations",
    rows: [
      ["`FunctionDeclaration`", "ir-owned", "The IR claim unit. Each rejection bucket reduces the claim set.", "#1376"],
      [
        "`MethodDeclaration`",
        "mixed",
        "#1370 Phase B; #3000-E adds subclass methods + `super.method()`. A plain instance method claims (measured 2026-08-15, #3583). Re-owned from #1370 (`done`) to #3522.",
        "#3522",
      ],
      [
        "`ConstructorDeclaration`",
        "mixed",
        "Source bodies lower into self-last `_init`; AST-free `_new` owns allocation and exact `super(...)` chains parent `_init`. Unsafe/externref/forward-ABI forms remain direct.",
        "#3522",
      ],
      [
        "`GetAccessorDeclaration`",
        "mixed",
        "#3000-B accessors; #3000-E subclass accessors (`Dog_get_breed`). A getter over a private slot claims (measured 2026-08-15, #3583). NESTED getters claim as of 2026-08-15 (#3522): admitted into the bounded nested ordinary class family and routed down the ordinary descriptor path, so a numeric getter and a getter reading `this` both compile once. The accessor-only WRITEBACK contract (string-returning getters, `dynamic` setters, `this`-free bodies) is unchanged and still owns accessor-ONLY classes. Static and computed-name getters stay direct. Re-owned from #3000 (`done`) to #3522.",
        "#3522",
      ],
      [
        "`SetAccessorDeclaration`",
        "mixed",
        "#3000-B accessors over the private slot; measured claimed 2026-08-15 (#3583). NESTED setters claim as of 2026-08-15 (#3522): a getter/setter pair that reads and writes `this` on a nested class compiles once, with setter evaluation ORDER pinned against the direct path. Static and computed-name setters stay direct. Re-owned from #3000 (`done`) to #3522.",
        "#3522",
      ],
      [
        "`EnumDeclaration`",
        "direct-only",
        'DECISION (#3583, 2026-08-15): adoptable, NOT deferred — but blocked on module-binding representation, not on anything enum-specific. Measured: `enum E { A = 1 }; … E.A` rejects at `expr-ident-not-in-scope`, and a plain module-level `const E = { A: 1 }` rejects at `expr-module-storage-unrepresentable` — the same gate, so an enum is just one more unrepresentable module binding. Re-owned from "(future)" to #2949, which owns that representation.',
        "#2949",
      ],
      ["`InterfaceDeclaration` / `TypeAliasDeclaration`", "deferred", "Type-erased; no Wasm output.", "—"],
    ],
  },
];

// --- selector buckets (cross-checked against canonical failure contracts) --
// reason -> [category, "what promotes a row"]. The set of keys MUST equal the
// IrFallbackReason union in the canonical failure contracts (enforced below).
const BUCKETS = {
  "body-shape-rejected": [
    "unintended",
    "Corpus bucket **0** (#2856); not strict while unsupported real-world shapes still legitimately use the direct front-end",
  ],
  "string-method-unsupported": [
    "unintended",
    "All checker-identified String method surfaces and arities have typed IR lowering (#3518)",
  ],
  "array-method-unsupported": [
    "unintended",
    "All checker-identified Array method surfaces and arities have typed IR lowering (#3518)",
  ],
  "primitive-method-unsupported": [
    "unintended",
    "All checker-identified primitive method surfaces and arities have typed IR lowering (#3518)",
  ],
  "function-invocation-method-unsupported": [
    "unintended",
    "`Function.call` / `Function.apply` receiver and argument semantics are represented in typed IR (#3518)",
  ],
  "logical-value-unsupported": [
    "unintended",
    "Logical value/result families and JavaScript short-circuit coercions are represented in typed IR (#3518)",
  ],
  "operand-coercion-unsupported": [
    "unintended",
    "Every supported operand coercion is represented through the canonical typed IR coercion engine (#4208)",
  ],
  "template-substitution-unsupported": [
    "unintended",
    "Template substitutions support the remaining typed coercion families (#3518)",
  ],
  "error-constructor-unsupported": [
    "unintended",
    "Error-family constructor identity, arity, and runtime intent are represented in typed IR (#3518)",
  ],
  "typed-array-constructor-unsupported": [
    "unintended",
    "TypedArray constructor identity, arity, and backend capability are represented in typed IR (#3518)",
  ],
  "date-constructor-unsupported": [
    "unintended",
    "Date constructor identity, arity, and backend capability are represented in typed IR (#3518)",
  ],
  "regexp-constructor-unsupported": [
    "unintended",
    "RegExp constructor identity, arity, and backend capability are represented in typed IR (#3529)",
  ],
  "call-resolution-unsupported": [
    "unintended",
    "Every supported call target resolves through the source-qualified whole-program ABI map (#3520)",
  ],
  "call-arity-unsupported": [
    "unintended",
    "Typed IR models the supported JavaScript call-arity/default/rest semantics (#3518)",
  ],
  "constructor-resolution-unsupported": [
    "unintended",
    "Every supported constructor target resolves through the source-qualified whole-program ABI map (#3520)",
  ],
  "constructor-arity-unsupported": [
    "unintended",
    "Typed IR models the supported JavaScript constructor-arity/default/rest semantics (#3518)",
  ],
  "class-projection-unsupported": [
    "unintended",
    "Class projection identity and storage are represented in the prepared class-unit model (#3522)",
  ],
  "class-member-unsupported": [
    "unintended",
    "All supported instance/static class members are represented in the prepared class-unit model (#3522)",
  ],
  "external-call": ["unintended", "Math.\\* / parseInt / Console wired through IR (#1371)"],
  "call-graph-closure": ["unintended", "Callees of claimed funcs all claimable themselves"],
  "recursive-type-evidence": [
    "unintended",
    "Recursive SCC has one checker-backed scalar ABI across parameters, returns, and call edges (#3500)",
  ],
  "param-shape-rejected": ["unintended", "Destructuring params supported (#1372)"],
  "param-type-not-resolvable": ["unintended", "TypeMap propagation reaches the param"],
  "return-type-not-resolvable": ["unintended", "TypeMap propagation reaches the return"],
  "type-resolution-failure": ["unintended", "Same"],
  "class-method": [
    "unintended",
    "#1370/#3000 B-C-E — corpus bucket **0** (#3000-E); NOT yet strict (still covers computed/generator/abstract names, static super, subclass-of-builtin)",
  ],
  "destructuring-param-complex": ["unintended", "Complex destructuring params lowered (subset of param-shape)"],
  "class-method-virtual": [
    "unintended",
    "`class.call` on a base-typed receiver lowers through a `__tag` virtual-dispatch intent instead of a static call to the declared class's member (#7000 step a; legacy has it, #1299)",
  ],
  "closure-signature-mismatch": [
    "unintended",
    "A function-typed parameter a caller may fill with a function of another Wasm signature: IR `closure.call` casts to the annotation's exact func type. Retires with an arity-adapting IR closure call or adapter thunks at the call site (#7003 step 2; legacy uses a `ref.test` arity cascade)",
  ],
  "string-builder-candidate": [
    "deferred",
    "Kill-switch only (`JS2WASM_IR_STRING_BUILDER=0`): builder loops are IR-claimed by default via the owned-append fast path (#3740/#3744)",
  ],
  "host-surface-unavailable": [
    "deferred",
    "Ambient host surface (`document`/…) referenced in a host-free target (standalone/wasi) — `hostExternCapability` defers, so IR *shape* coverage can never close it. DOM is permanent here: legacy's own standalone body for those units leaks `env.Document_createElement` past the #2961 gate, so there is nothing host-free to lower to. `console.*` was the fixable member and LEFT this bucket in #4462, which gave it its own capability row (`consoleSurfaceCapability`) over the host-free `__stdout_append` sink (#3469); a console call still lands here when the sink is absent or the call shape is outside the lowered slice (multi-arg, expression position, a method the IR does not lower)",
  ],
  "async-function": ["deferred", "Async bodies — CPS lowering tracked separately (#1373/#1796)"],
  "async-generator": ["deferred", "Out of scope long-term"],
  "generator-function": [
    "deferred",
    "Sync generators on host-free lanes, refused at select until the IR lowers them (#7850)",
  ],
  "deferred-feature": ["deferred", "`eval` / `Proxy` / `with` — wont-fix"],
  "type-parameters": ["deferred", "Generics specialisation (future)"],
  "non-export-modifier": ["deferred", "`async` / declare-only — narrow"],
  unnamed: ["deferred", "Anonymous default exports"],
};

// --- prose blocks (verbatim) -----------------------------------------------
const HEADER = `# IR Adoption Status — AST node kinds

Source of truth for which AST node kinds are owned by the typed IR
(\`src/ir/from-ast.ts\`) vs. handled exclusively by the direct AST→Wasm
codegen (\`src/codegen/\`). Companion document to
[\`docs/architecture/codegen-axes.md\`](../../docs/architecture/codegen-axes.md).

**North star (goal \`ir-full-coverage\`, elevated 2026-07-02):** ALL AST node
kinds route through the IR front-end; WasmGC vs linear is purely a backend
fork below the IR (\`BackendEmitter\`); the direct AST→Wasm path is
**deprecation-tracked by this file**, not a peer front-end. Every
\`direct-only\` / \`mixed\` row here is a migration TODO (except \`deferred\`
rows, which die with the direct path). See the "North star" section of the
codegen-axes doc and \`plan/goals/ir-full-coverage.md\`; ratchet #2855,
bucket work #2856–#2859.

> **Generated file — do not edit by hand.** Regenerate with
> \`pnpm run gen:ir-adoption\` after editing the curated data in
> \`scripts/gen-ir-adoption.mjs\`. The quality CI job runs \`--check\` and fails
> when this file is stale. Per-kind rows are curated; the selector-bucket
> table is cross-checked against the \`IrFallbackReason\` union in
> \`src/shared/contracts/ir-preparation-failure.ts\`, so a new rejection reason there forces an update here.

## Status legend

- **ir-owned** — IR's \`from-ast.ts\` handles the kind and the selector
  (\`select.ts\`) claims functions containing it. Direct codegen still has a
  body but the IR-compiled body is the one that ships when
  \`experimentalIR: true\` (the default).
- **mixed** — \`from-ast.ts\` handles a *subset* of the kind. Whole-function
  rejection by the selector or per-node throws inside \`from-ast.ts\` causes
  the function to fall back to direct codegen via the demote-to-warning
  path in \`src/codegen/index.ts\` — the \`catch\` around \`planIrOverlay\`'s
  override-map build (a selector-claimed function whose types can't be
  resolved) and \`formatIrPathFallbackDiagnostic\` (an IR build/verify/lower
  throw); both emit a severity-\`warning\`. Cited by ANCHOR: the absolute
  line numbers that used to appear here went stale twice. Ratchet target:
  drive the rejection bucket to zero, then promote to \`ir-owned\`.
- **direct-only** — IR has no handler; direct codegen is the only path. A
  function touching one of these kinds is rejected by the selector and
  compiles entirely via legacy.
- **deferred** — IR will not adopt this kind; it stays direct-only by
  design (e.g. \`eval\`, \`with\`, \`Proxy\`).`;

const BUCKETS_INTRO = `## Selector buckets (one row = one reason from \`src/shared/contracts/ir-preparation-failure.ts\`)

These are the reasons a \`FunctionDeclaration\` ends up in \`mixed\` rather
than \`ir-owned\`. Driving each unintended bucket to zero promotes the
relevant kind row above.

**Module-level unit (#3142, gate G3).** Since Slice 1 the selector also
assesses the top-level statement list as a synthetic \`<module-init>\` claim
unit (\`IrSelection.moduleInit\`, \`trackFallbacks\` only). Its rejections
REUSE the reasons below but are baselined separately — the \`moduleLevel\`
section of \`scripts/ir-fallback-baseline.json\` counts one entry per corpus
MODULE whose module-init unit is not claimable (gated must-not-increase by
\`check:ir-fallbacks\`). Slice 2 wires the actual lowering + the
\`__module_init\` slot patch; only then do legacy statement handlers become
per-file deletable (gate G3 in \`plan/log/3090-phase0-legacy-delete-list.md\`).
The current corpus floor is **0** (#3517): Calendar's nine-statement initializer
and Algorithms' top-level generic Map initializer are both IR-owned.`;

// (#7002) The bucket counts are a playground-corpus measurement; say so under
// the table and point at the wide-corpus ledger.
const BUCKETS_CORPUS_NOTE = `**Which corpus these counts describe (#7002).** \`scripts/ir-fallback-baseline.json\`
and \`check:ir-only\` measure the playground corpus only
(\`website/playground/examples/\`, five entries for \`check:ir-only\`), so a
bucket at **0** here says nothing about test262-scale code. The wide number is
the IR claim ledger — \`npx tsx scripts/ir-claim-ledger.mts --stride 40\`
(playground + every 40th test262 file, \`trackIrOutcomes\` on), committed as
[\`benchmarks/results/ir-claim-ledger-standalone.json\`](../../benchmarks/results/ir-claim-ledger-standalone.json)
and refreshed nightly by the advisory \`IR claim ledger\` workflow.`;

// --- post-claim codes (#3341 Slice C; cross-checked against src/codegen/index.ts)
//
// Every `IrUnsupportedCode` with a LIVE throw site at a post-claim stage
// (`build`/`verify` — `lower`/`backend-legality` cannot express `unsupported`).
// The classification is criterion (c) of the Slice C promotion bar: `strict`
// codes are promoted into `STRICT_IR_POSTCLAIM_CODES` and hard-error; every
// other row is a documented capability gap that must keep demoting to legacy.
// `build()` fails if the two disagree, so neither side can drift alone.
const POSTCLAIM = {
  "class-member-unsupported": [
    "strict",
    "Its only post-claim arm (integration.ts, `isCtorMember`) restates `collectIrClassInstanceInitializers === undefined` — the exact helper the selector's `constructorFieldInitializersAreIrSafe` already ran, on both the explicit- and implicit-constructor paths. Reaching it on a CLAIMED ctor is a selector⇄builder desync.",
  ],
  "array-representation-unsupported": [
    "capability gap",
    "Three arms mirror the selector's holey-Array gate, but the fourth (widening/heterogeneous sink) is a deliberate demote to the safe boxed lowering. #4502 added 19 more from-ast arms (array/vec literal, pattern, for-of carrier).",
  ],
  // --- #4502: codes that GAINED live post-claim throw sites in the from-ast
  // bare-`Error` sweep. Each is a capability gap by construction: the arm names
  // a source shape the IR lowering does not cover yet, and the legacy body
  // lowers it. None restates a predicate the selector already evaluated, so
  // none is a promotion candidate.
  "call-arity-unsupported": [
    "capability gap",
    "#4502 — JS permits under/over-application, so a call whose arity the IR arm cannot lower is legal source.",
  ],
  "call-graph-closure": [
    "capability gap",
    '#4502 — `direct call to "f" has no exact AST-site plan`: the callee is not a claimed unit, so there is no IR call target (the #3518 measurement).',
  ],
  "call-resolution-unsupported": [
    "capability gap",
    "#4502 — a callee/argument shape the IR call lowering does not yet resolve (spread sources, capture shapes, arg carriers).",
  ],
  "destructuring-param-complex": [
    "capability gap",
    "#4502 — object binding-pattern shapes outside slice 8a (rest, defaults, nested, computed keys) reached from a claimed body.",
  ],
  "logical-value-unsupported": [
    "capability gap",
    "#4502 — `&&`/`||` operands that are not the i32 bool carrier; ordinary untyped JS reaches this.",
  ],
  "param-shape-rejected": [
    "capability gap",
    "#4502 — a parameter shape outside the IR param slice, plus the non-f64 expression-default sentinel carrier.",
  ],
  "property-access-unsupported": [
    "capability gap",
    "#4502 — the READ sibling of `property-write-unsupported`; a `.p` access on a receiver/property shape not yet in the IR slice. The only new code the sweep added.",
  ],
  "type-resolution-unsupported": [
    "capability gap",
    "#4502 gave it build-stage arms too (typeNodeToIr / resolveIrType / closureParameterTypeToIr); previously resolve-stage only. Same #1921 contract: a type the IR cannot represent is a gap, and hard-failing it regresses real programs.",
  ],
  "body-shape-rejected": [
    "capability gap",
    "One post-claim arm fires when `dynamicForInPlan` is absent — real on the LINEAR backend, whose resolver does not supply it.",
  ],
  "class-method-virtual": [
    "capability gap",
    "#7000 builder backstop: an overridden member on a class-typed receiver the selector could not attribute; needs IR virtual dispatch.",
  ],
  "compound-assign-unsupported": ["capability gap", "#3565 restored demote-to-legacy contract."],
  "constructor-arity-unsupported": [
    "capability gap",
    "`new Number()` / `new Boolean()` reach it; there is no selector arity gate for primitive wrappers.",
  ],
  "element-access-unsupported": ["capability gap", "#3565 restored demote-to-legacy contract."],
  "element-store-unsupported": ["capability gap", "#3565 restored demote-to-legacy contract."],
  "imported-call-planning-unsupported": [
    "capability gap",
    "Host-free targets legitimately lower generators via the legacy native state machine.",
  ],
  "method-call-unsupported": ["capability gap", "A receiver/method the IR method-call lowering does not yet handle."],
  "module-init-legacy-coupling": [
    "capability gap",
    "Designed withdrawals where legacy owns the initializer. MEASURED NON-ZERO on the Slice C sweep (1/1340).",
  ],
  "nullish-value-unsupported": ["capability gap", "Bare `null` in an f64 context; #2949 owns the representation."],
  "operand-coercion-unsupported": ["capability gap", "Operand coercions not yet in the typed IR engine (#4208)."],
  "property-write-unsupported": ["capability gap", "Property assignment on a receiver shape outside slice 4."],
  "return-type-legacy-coupling": ["capability gap", "#3565 restored contract — the verify.ts #1798 return gate."],
  "string-evidence-unsupported": ["capability gap", "The typed `+=` proof gate lacks checker/producer evidence."],
  "throw-value-unsupported": ["capability gap", "#4035 — `throw 42` / bare `throw` defer to legacy."],
  "unboxed-number-local-unprovable": ["capability gap", "#3784 — the no-box NUMBER-local proof gate."],
  "unknown-class-construction": ["capability gap", "#4035 — a selector-claimed class with no resolver metadata."],
  "void-call-expression": ["capability gap", "A void call in value position is legal source, not a desync."],
};

const POSTCLAIM_INTRO = `## Post-claim codes (#3341 Slice C — after the claim, not before)

The buckets above are decided BEFORE the IR claims a unit. A unit the
selector already claimed can still fail, carrying a typed
\`IrUnsupportedCode\` at a post-claim \`stage\`; those are baselined per
stage in the \`postClaim\` section of \`scripts/ir-fallback-baseline.json\`
(gated must-not-increase, all buckets empty today).

A post-claim demote is legitimate only when the failing arm is a
**capability gap**. When it instead restates a predicate the selector's own
gate already evaluated, firing it post-claim is a selector⇄builder desync —
"IR must always handle" — and the silent demote hides a compiler bug. Those
codes are listed in \`STRICT_IR_POSTCLAIM_CODES\`
(\`src/codegen/index.ts\`) and hard-error instead.

Corpus-zero is **necessary but not sufficient** for promotion (the premise
this issue was re-scoped to correct; Slice B's over-promotion had to be
narrowed by #3565, #3784 and #4035). The full bar is in the code comment at
\`STRICT_IR_POSTCLAIM_CODES\`. Stage scope is \`build\`/\`verify\`/\`lower\`/
\`backend-legality\`; \`resolve\` is deliberately excluded — it is where a
claim is legitimately withdrawn, and it carries the #1921
\`type-resolution-unsupported\` contract.`;

const FOOTER = `## How to update this table

This file is generated. To move a row:

1. Edit the row's Status (and Notes/Tracking) in the \`SECTIONS\` data in
   \`scripts/gen-ir-adoption.mjs\`, then run \`pnpm run gen:ir-adoption\`.
2. If it crossed \`mixed → ir-owned\`, remove its rejection bucket from
   \`scripts/ir-fallback-baseline.json\` (the IR fallback gate enforces it
   cannot regress).
3. Drop the tracking issue reference if the issue closed.
4. If you discovered a new rejection bucket, add it to the \`IrFallbackReason\`
   union in \`src/shared/contracts/ir-preparation-failure.ts\` **and** to \`BUCKETS\` here — the generator
   cross-checks the two and fails otherwise.

The aim of #2855 is that every "unintended" bucket reaches zero. The
"deferred" buckets are stable — they're a documented decision, not a TODO.`;

// --- table rendering -------------------------------------------------------
function renderTable(headers, rows) {
  const cols = headers.length;
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const fmtRow = (cells) => "| " + cells.map((c, i) => c.padEnd(widths[i])).join(" | ") + " |";
  const sep = "|" + widths.map((w) => "-".repeat(w + 2)).join("|") + "|";
  return [fmtRow(headers), sep, ...rows.map(fmtRow)].join("\n");
}

function build() {
  const parts = [HEADER];
  for (const s of SECTIONS) {
    parts.push(`## ${s.title}\n\n` + renderTable(["Kind", "Status", "Notes", "Tracking"], s.rows));
  }
  const bucketRows = Object.entries(BUCKETS).map(([reason, [cat, promotes]]) => [`\`${reason}\``, cat, promotes]);
  parts.push(BUCKETS_INTRO + "\n\n" + renderTable(["Bucket reason", "Category", "What promotes a row"], bucketRows));
  parts.push(BUCKETS_CORPUS_NOTE);
  crossCheckPostClaim();
  const postClaimRows = Object.entries(POSTCLAIM)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, [cls, why]]) => [`\`${code}\``, cls, why]);
  parts.push(POSTCLAIM_INTRO + "\n\n" + renderTable(["Post-claim code", "Classification", "Why"], postClaimRows));
  parts.push(FOOTER);
  return parts.join("\n\n") + "\n";
}

// --- from-source cross-check -----------------------------------------------
function selectReasons() {
  const raw = readFileSync(REASONS_TS, "utf8");
  // Strip block and line comments first — inter-member comments contain `;`
  // and `"…"` that would otherwise truncate or pollute the union capture.
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  // Extract the `export type IrFallbackReason = | "a" | "b" ...;` union members.
  const m = src.match(/\btype\s+IrFallbackReason\s*=\s*([\s\S]*?);/);
  if (!m) throw new Error(`could not locate IrFallbackReason union in ${REASONS_PATH}`);
  const reasons = new Set();
  for (const lit of m[1].matchAll(/"([a-z][a-z-]*)"/g)) reasons.add(lit[1]);
  if (reasons.size === 0) throw new Error("IrFallbackReason union parsed to zero members");
  return reasons;
}

function crossCheck() {
  const fromSource = selectReasons();
  const documented = new Set(Object.keys(BUCKETS));
  const missing = [...fromSource].filter((r) => !documented.has(r));
  const extra = [...documented].filter((r) => !fromSource.has(r));
  if (missing.length || extra.length) {
    const lines = [`selector-bucket cross-check FAILED (${REASONS_PATH} ⇄ BUCKETS):`];
    if (missing.length) lines.push(`  in ${REASONS_PATH} but missing from BUCKETS: ${missing.join(", ")}`);
    if (extra.length) lines.push(`  in BUCKETS but not in ${REASONS_PATH}: ${extra.join(", ")}`);
    lines.push("  → reconcile BUCKETS in scripts/gen-ir-adoption.mjs.");
    throw new Error(lines.join("\n"));
  }
}

/**
 * (#3341 Slice C) The `strict` rows here must EQUAL `STRICT_IR_POSTCLAIM_CODES`
 * in src/codegen/index.ts. Criterion (c) of the promotion bar is "documented in
 * plan/log/ir-adoption.md as IR-must-always-handle"; without this check that
 * documentation could silently drift away from the set that actually
 * hard-errors, which is exactly how a promotion stops being reviewable.
 */
function crossCheckPostClaim() {
  const src = readFileSync(CODEGEN_TS, "utf8");
  const m = src.match(/STRICT_IR_POSTCLAIM_CODES[\s\S]*?new Set<IrUnsupportedCode>\(\[([\s\S]*?)\]\)/);
  if (!m) throw new Error("could not locate STRICT_IR_POSTCLAIM_CODES in src/codegen/index.ts");
  const body = m[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const promoted = new Set([...body.matchAll(/"([a-z][a-z-]*)"/g)].map((lit) => lit[1]));
  const documented = new Set(
    Object.entries(POSTCLAIM)
      .filter(([, [cls]]) => cls === "strict")
      .map(([code]) => code),
  );
  const missing = [...promoted].filter((c) => !documented.has(c));
  const extra = [...documented].filter((c) => !promoted.has(c));
  if (missing.length || extra.length) {
    const lines = ["post-claim strict cross-check FAILED (src/codegen/index.ts ⇄ POSTCLAIM):"];
    if (missing.length) lines.push(`  promoted in STRICT_IR_POSTCLAIM_CODES but not documented strict: ${missing}`);
    if (extra.length) lines.push(`  documented strict but not in STRICT_IR_POSTCLAIM_CODES: ${extra}`);
    lines.push("  → reconcile POSTCLAIM in scripts/gen-ir-adoption.mjs.");
    throw new Error(lines.join("\n"));
  }
}

// --- main ------------------------------------------------------------------
const check = process.argv.includes("--check");
crossCheck();
// Format through Prettier (markdown parser, repo config) so the committed file
// is identical to what `format:check` expects — otherwise the freshness gate
// and the format gate would contradict each other.
const prettierConfig = (await prettier.resolveConfig(DOC)) || {};
const generated = await prettier.format(build(), { ...prettierConfig, parser: "markdown" });

if (check) {
  const current = readFileSync(DOC, "utf8");
  if (current !== generated) {
    console.error("plan/log/ir-adoption.md is STALE.\n" + "Run `pnpm run gen:ir-adoption` and commit the result.");
    process.exit(1);
  }
  console.log("ir-adoption.md is up to date.");
} else {
  writeFileSync(DOC, generated);
  console.log(
    `Wrote ${DOC} (${SECTIONS.reduce((n, s) => n + s.rows.length, 0)} kind rows, ${Object.keys(BUCKETS).length} buckets).`,
  );
}
