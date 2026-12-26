// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * What the AST lowering (`from-ast.ts`) is given for a function, what it carries through the body, and what it returns.
 * Types only, so that a topic of the lowering can live in its own module and still take the context.
 */

import type { ts } from "../../ts-api.js";
import type { TypeOracle } from "../../checker/oracle.js";
import type { IrSourceMapDerivedSource } from "../../shared/contracts/ir-unit-inventory.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import type { CheckedBounds } from "../analysis/loop-counter.js";
import type { EmptyArrayElementInference } from "../arrays/array-element-inference.js";
import type {
  IrCountedStringAppendLoweringPlan,
  IrDirectCallLoweringPlan,
  IrFnctorNativeStringBoundaryPlan,
  IrFnctorParameterPreselectionPlan,
  IrFromAstResolver,
  IrHostDateGetterLoweringPlan,
  IrHostDateSnapshotLoweringPlan,
  IrHostVoidCallbackLoweringPlan,
  ModuleBindingGlobal,
} from "../ast-lowering-plans.js";
import type { IrGeneratorLoweringOptions } from "../async/generator-selection.js";
import type { IrPromiseDelayLoweringPlans } from "../async/promise-delay-lowering.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { ClassInitializer } from "../classes/class-initializer-units.js";
import type { IrClassInstanceInitializer } from "../classes/class-instance-initializers.js";
import type { CounterPlan } from "../control-flow/checked-counter-loop.js";
import type { ResourceScope } from "../dynamic/dynamic-disposal.js";
import type { ScopeBinding } from "../from-ast.js";
import type { ArgumentsFrame } from "../functions/arguments-object.js";
import type { FunctionValueLoweringPlans } from "../functions/function-object-lowering.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import type { IrClassShape, IrFunction, IrLabelId, IrType } from "../nodes.js";
import type { I32PureNames } from "../numeric/i32-pure-bitwise.js";
import type { LatticeParamFacts } from "../numeric/lattice-param-facts.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import type { ProvenCharReads } from "../strings/char-read-loop.js";
import type { ScannerLookahead } from "../strings/scanner-lookahead-lowering.js";
import type { InPlaceContext } from "./in-place-callback-lowering.js";
import type { ObjectEnvironment as ObjectEnvironmentRecord } from "./object-environment.js";
import type { FrontendSourceScope, IrFunctionSourceMapContext } from "./source-sites.js";

export interface AstToIrOptions extends FunctionValueLoweringPlans, IrGeneratorLoweringOptions {
  readonly sourceMap?: IrFunctionSourceMapContext;
  readonly exported?: boolean;
  /** Explicit string-typed unary numeric conversion; omission keeps historical lowering. */
  readonly stringNumericCoercion?: "number-boundary";
  /** Explicit semantic f64 throw boxing; provider admission remains a separate preparation decision. */
  readonly numericThrow?: "number-boundary";
  /** (#7364) No selector claimed the unit (the Prepared producer): see `refuseUnselected`. */
  readonly unselected?: true;
  /**
   * (#8038, #8151) A top-level declaration's own function object, held by an unwritten home: what its generator start
   * hands out and its arguments object's `callee` is.
   */
  readonly ownFunctionObject?: ModuleBindingGlobal;
  /** (#9735) The unit takes that object as a leading parameter, by its contract (`IrDirectCallSignature`). */
  readonly leadingFunctionObject?: true;
  /** Authoritative identity for the main artifact and exact feature-plan owner. */
  readonly ownerUnitId: IrUnitId;
  /**
   * #1370 Phase B: explicit name for the lowered function. Required for
   * MethodDeclaration (where `.name` is `PropertyName`, not Identifier)
   * and ConstructorDeclaration (which has no name node at all). For
   * top-level FunctionDeclaration this can be omitted; the caller's
   * `fn.name.text` is used as a fallback.
   */
  readonly funcName?: string;
  /**
   * #1370 Phase B: when set, the lowered function gets an implicit
   * `__self` parameter as its FIRST parameter, and `this` is bound in
   * the body's scope to that parameter's SSA value. Pass when lowering
   * an instance method — the legacy `class-bodies.ts` pre-allocates
   * instance method signatures as `[(ref $structTypeIdx), ...userParams]`
   * (see `class-bodies.ts:301`); the IR-lowered body must mirror that
   * layout exactly so existing legacy callers' `call $methodFuncIdx`
   * ops route to the correct typeIdx.
   *
   * The `IrType` should be `{ kind: "class"; shape }` so `this.field`
   * accesses resolve via `class.get` / `class.set` against the shape's
   * field list.
   *
   * Static methods don't get a `selfParam`; constructor init bodies use the
   * dedicated final-parameter mode below.
   */
  readonly selfParam?: { readonly type: IrType };
  /**
   * #3522 constructor retirement: lower a source constructor as the
   * allocator-independent `<Class>_init` body. User parameters keep their
   * source order and the caller-supplied class receiver is appended as the
   * final parameter, matching the frozen direct ABI
   * `(...ctorParams, self) -> self`. Mutually exclusive with
   * `selfParam`.
   */
  readonly constructorInitClassShape?: IrClassShape;
  /** Ordered own-instance field work executed by this constructor `_init`. */
  readonly constructorFieldInitializers?: readonly IrClassInstanceInitializer[];
  /** Synthesized derived constructor: forward every ABI parameter to this parent. */
  readonly implicitConstructorParentShape?: IrClassShape;
  /**
   * If present, overrides the IR types for the function's own parameters.
   * Indexed by parameter position. Used when the AST lacks explicit TS
   * type annotations and the Phase-2 propagation pass has inferred types.
   */
  readonly paramTypeOverrides?: readonly IrType[];
  /** Source-certified, per-function AST identities; never serialized or physically resolved. */
  readonly logicalVectorTypes?: ReadonlyMap<
    ts.ParameterDeclaration | ts.VariableDeclaration | ts.Expression,
    Extract<IrType, { kind: "vec" }>
  >;
  /**
   * If present, overrides the IR return type. Same rationale as
   * `paramTypeOverrides`.
   *
   * Slice 14 (#1228) — null = void return (zero Wasm result types). The
   * IrFunctionBuilder is constructed with `[]` results and the lowerer
   * accepts bare `return;` and fall-through tails.
   */
  readonly returnTypeOverride?: IrType | null;
  /** Exact source candidate; caller audits every lowered return. Omission preserves legacy lowering. */
  readonly booleanReturnBoundary?: ts.FunctionLikeDeclaration;
  /**
   * Map from callee function name to that callee's IR types (param +
   * return). Consulted when lowering a CallExpression whose callee is a
   * local function. Missing entries cause the lowerer to throw — the
   * selector's call-graph closure should guarantee every call we reach
   * has an entry.
   *
   * Slice 14 (#1228) — `returnType: IrType | null`. Null means a void
   * callee — calls in expression position (`x = f();`) are spec-illegal
   * for void; calls in statement position (`f();`) are fine.
   */
  readonly calleeTypes?: ReadonlyMap<string, { params: readonly IrType[]; returnType: IrType | null }>;
  /** Exact source direct-call plans keyed by the certified AST call node. */
  readonly directCalls?: ReadonlyMap<ts.CallExpression, IrDirectCallLoweringPlan>;
  /** Exact late #3521 fnctor projection consumed by property/call lowering. */
  readonly fnctorParameterPreselection?: IrFnctorParameterPreselectionPlan;
  /** Exact native-string runtime boundaries keyed by AST call site. */
  readonly fnctorNativeStringBoundaries?: ReadonlyMap<ts.CallExpression, IrFnctorNativeStringBoundaryPlan>;
  /** (#3214) Exact imported-call, function-value, and host-callback AST-site plans. */
  readonly hostVoidCallbacks?: ReadonlyMap<ts.ArrowFunction, IrHostVoidCallbackLoweringPlan>;
  readonly hostDateSnapshots?: ReadonlyMap<ts.NewExpression, IrHostDateSnapshotLoweringPlan>;
  readonly hostDateGetters?: ReadonlyMap<ts.CallExpression, IrHostDateGetterLoweringPlan>;
  /** (#2856) Exact Promise-delay construction/timer/resolve node plans. */
  readonly promiseDelays?: IrPromiseDelayLoweringPlans;
  /** Exact source/unit/provider plans for counted-string loop consumption. */
  readonly countedStringAppends?: ReadonlyMap<ts.ForStatement, IrCountedStringAppendLoweringPlan>;
  /** Exact source-unit identities for nested executable declarations. */
  readonly identityContext?: IrPlanningIdentityContext;
  /**
   * Slice 4 (#1169d): map from class name to that class's IR shape
   * (fields + methods + constructor signature). Consulted when lowering
   * NewExpression / class-receiver PropertyAccess / class-receiver
   * method calls. Missing entries cause the relevant lowering case to
   * throw, falling back to legacy.
   */
  readonly classShapes?: ReadonlyMap<string, IrClassShape>;
  /**
   * Slice 6 part 4 refactor (#1185): the from-ast view of the IR
   * lowerer's resolver. It decides the string for-of strategy
   * (`nativeStrings()`), the slot types of native strings
   * (`resolveString()`) and element and data-array types (`resolveVec()`).
   *
   * Optional so existing tests / callers that don't need string or
   * vec type resolution can keep working. The `lowerForOfStatement`
   * arms that DO need it (string + vec) throw a clean fall-back-to-
   * legacy error when the resolver is absent or returns `null`.
   *
   * The integration layer (`compileIrPathFunctions`) is the canonical
   * supplier — it builds the resolver (or its subset) eagerly and
   * passes it in.
   */
  readonly resolver?: IrFromAstResolver;
  /** Optional-chain nullability check (#1281). When absent, `?.` / `?.()` throw to legacy. */
  readonly checker?: ts.TypeChecker;
  /**
   * (#4218) The compile's `ctx.oracle` — the backend-selected type oracle.
   * When present it is used for the numeric-fact queries below INSTEAD of
   * wrapping `checker` in an ad-hoc `TsCheckerOracle`, so the
   * `oracleBackend` option/env actually governs these paths.
   */
  readonly oracle?: TypeOracle;
  /**
   * (#2782, #3765) Whether a local whose value lowered to an unboxed scalar surely holds a number, or a boolean where the
   * scalar is one; only a pipeline that coerces an `any` to a scalar has to ask (`legacy/ir-bridge/scalar-local-proof.ts`).
   */
  readonly scalarLocalProof?: (
    declaration: ts.VariableDeclaration,
    kind: "f64" | "i32",
    isBound: (name: string) => boolean,
  ) => boolean;
  /**
   * #1586: module-global allocation-site registry. When supplied, the builder,
   * and that of every lifted closure on the same registry, mints a stable `AllocSiteId` for every value-creating instr (object.new,
   * closure.new, string.const, …). Optional — when absent, `alloc` fields stay
   * unset, which is inert at lowering (byte-identical output).
   */
  readonly allocRegistry?: AllocSiteRegistry;
  /**
   * (#3142 Slice 2) The function being lowered is the synthetic
   * `<module-init>` claim unit (the top-level statement population wrapped
   * by `makeModuleInitSynthetic`). Mirrors the constructor-body precedent:
   * every statement lowers as a plain body statement via `lowerStmt` (no
   * tail requirement) and the builder terminates with an empty `return`.
   * Uses `moduleBindings` for top-level declared names. Only a value-producing eval has a result.
   */
  readonly moduleInitUnit?: boolean;
  /** (#8336) The class and placement whose fields the unit defines, in place of a source body. */
  readonly classInitializer?: ClassInitializer;
  /** This called Script returns the value of its final expression. */
  readonly evalCompletion?: boolean;
  /**
   * (#7106 S3c) The function reads its own `this` through `dyn.current_this`
   * (codegen's `functionThisStrictness`, the same answer the selector used);
   * the value is the function code's strictness. Absent → `this` is unbound.
   */
  readonly ambientThisStrict?: boolean;
  /** (#7260) The function code's strictness: a dynamic PutValue's failure rule. Absent → unknown. */
  readonly functionCodeStrict?: boolean;
  /**
   * (#3142 Slice 2) Module-scope bindings → the Wasm global the legacy
   * backend allocated for each (`__mod_<name>`, plus the `__tdz_<name>`
   * flag when legacy tracks one). A top-level `let`/`const` declaration
   * for a name in this map lowers as a symbolic `global.set` against that
   * SAME storage slot (and binds in scope as a `moduleGlobal`
   * ScopeBinding), so every other function — legacy or IR — observes the
   * initialized value exactly as it does with the legacy `__module_init`
   * body. Capability C admits f64/i32 and branded externref-backed globals;
   * unsupported storage still demotes.
   */
  readonly moduleBindings?: ReadonlyMap<string, ModuleBindingGlobal>;
  /**
   * Host-lane dynamic method names observed while lowering IR. The legacy
   * finalizer uses this shared set to expose ordinary class-member bridges for
   * dynamic receivers; standalone/WASI callers may omit it.
   */
  readonly hostDynamicClassMethodNames?: Set<string>;
}

/**
 * Slice 3 (#1169c): lowering an outer function may produce additional
 * lifted IR functions (one per nested function declaration / closure
 * expression). The integration layer treats these as synthesized
 * BuiltFns that get fresh funcIdx slots.
 */
export interface LoweredFunctionResult {
  readonly sourceMapDerivedSources?: readonly IrSourceMapDerivedSource[];
  readonly main: IrFunction;
  readonly lifted: readonly IrFunction[];
  /** Exact allocation-side provenance for `lifted`, joined by ID rather than array position. */
  readonly liftedUnitProvenance: readonly IrDerivedUnitProvenance[];
  /** Plans actually consumed by this exact source artifact. */
  readonly countedStringAppendPlans?: readonly IrCountedStringAppendLoweringPlan[];
}

export type ObjectEnvironment = ObjectEnvironmentRecord<Map<string, ScopeBinding>>;

/**
 * What the lowering of one function body reads and records. The picked fields come from the options and mean the same
 * here; a lifted closure or nested function gets a context of its own, which leaves some of them out.
 */
export interface LowerCtx
  extends
    FrontendSourceScope,
    FunctionValueLoweringPlans,
    InPlaceContext<LowerCtx>,
    Pick<
      AstToIrOptions,
      | "stringNumericCoercion"
      | "numericThrow"
      | "unselected"
      | "logicalVectorTypes"
      | "ownerUnitId"
      | "calleeTypes"
      | "directCalls"
      | "fnctorParameterPreselection"
      | "fnctorNativeStringBoundaries"
      | "hostVoidCallbacks"
      | "hostDateSnapshots"
      | "hostDateGetters"
      | "promiseDelays"
      | "countedStringAppends"
      | "functionCodeStrict"
      | "identityContext"
      | "classShapes"
      | "resolver"
      | "checker"
      | "oracle"
      | "scalarLocalProof"
      | "hostDynamicClassMethodNames"
      | "allocRegistry"
    > {
  readonly evalValues?: { slot: number; values: ReadonlySet<ts.ExpressionStatement> };
  /** Builder identity prevents a main-body proof leaking into lifted/nested bodies. */
  readonly booleanReturnBuilder?: IrFunctionBuilder;
  readonly scannerLookahead?: ScannerLookahead;
  readonly logicalVectorConsumed?: Set<ts.Node>;
  readonly scope: Map<string, ScopeBinding>;
  /** The innermost `with` statement's object Environment Record the code being lowered runs in (Prepared lane). */
  readonly objectEnvironment?: ObjectEnvironment;
  readonly funcName: string;
  // Slice 14 (#1228) — `null` means the enclosing function is void.
  // `lowerTail` checks this to accept bare `return;` / fall-through tails.
  readonly returnType: IrType | null;
  readonly consumedCountedStringAppends: IrCountedStringAppendLoweringPlan[];
  /** (#7106 S1e) The entry-time `arguments.length` value of this top-level function, when its body reads it. */
  readonly argumentsFrame?: ArgumentsFrame;
  /** Slice 3 — output bin for lifted closures / nested funcs. */
  readonly lifted: IrFunction[];
  /** Structural provenance emitted alongside each lifted function. */
  readonly liftedUnitProvenance: IrDerivedUnitProvenance[];
  /** Slice 3 — mutable counter for synthesizing lifted-func names. */
  readonly liftedCounter: { value: number };
  /**
   * Slice 6 part 2 (#1181) — names of `let` bindings that are mutated
   * somewhere in the function body (assignments via `=`, `+=`, `-=`,
   * `*=`, `/=`, or pre/postfix `++`/`--`). Mutated lets bind as a
   * `slot` ScopeBinding instead of `local` so cross-iteration writes
   * propagate correctly. Computed once per outer function in
   * `lowerFunctionAstToIr` via the shared binding-mutation scan.
   */
  readonly mutatedLets: ReadonlySet<string>;
  /**
   * #3795 — direct-body mutable string-literal locals whose every later
   * write is a statement-position dynamic string concat. Selection and
   * lowering share the immutable proof so the local can use the canonical
   * dynamic carrier without widening arbitrary mutable strings.
   */
  readonly dynamicStringLocals: ReadonlySet<string>;
  /**
   * (#3758) Names proven (`computeI32PureNames`) to always hold a clean int32 value when read. Consulted ONLY by
   * `isI32PureExprIR`/`emitI32PureExpr`, to lower a bitwise operator's operand through native i32 arithmetic instead of
   * the ToInt32 dance: it never changes a local's declared IrType. Computed per function body, like `mutatedLets`.
   */
  readonly i32PureNames: I32PureNames;
  /**
   * (#3741) DECLARATION NODES (whose names are a subset of `mutatedLets`) whose Wasm SLOT is declared `i32` instead of
   * `f64`, planned by `planI32Slots`. Keyed on the node, never on the name: two sibling `for (let i = …)` loops are two
   * bindings, and a name-keyed set would have to reject both. Distinct from `i32PureNames` above, which is a
   * VALUE-range fact used to pick cheaper arithmetic: this one changes the STORAGE, which removes the loop-carried
   * `f64 -> i32 -> f64` round trip. The binding's LOGICAL `IrType` stays `f64`, so no consumer of an identifier read
   * observes the promotion. Absent for nested-function / closure contexts.
   */
  readonly i32Slots?: ReadonlySet<ts.VariableDeclaration>;
  /** (#3760) `i32Slots` and `i32PureNames` under the bounds a loop's copy has checked, and those bounds. */
  readonly planCounters?: (checked: CheckedBounds) => CounterPlan;
  readonly checkedBounds?: CheckedBounds;
  /**
   * #3502 conservative ownership proof for string builders. Each symbol is a
   * fresh empty-string `let` whose loop-local uses are discarded `+=` writes
   * only. Linear backends may therefore reuse its current allocation without
   * exposing mutation through a JavaScript string alias.
   */
  readonly ownedStringAppendSymbols: ReadonlySet<ts.Symbol>;
  /**
   * #3501 function-wide may-alias/evidence closure for unannotated `[]`.
   * It is analysis-only: allocation remains the ordinary vec.new_fixed site.
   */
  readonly emptyArrayInference: EmptyArrayElementInference;
  /**
   * (#2972) Locals bound once to a string literal and never reassigned
   * (incl. nested-function writes) → the literal's code-unit length. Feeds
   * the proven-in-bounds string element read in `lowerElementAccess`.
   * Populated for the OUTER function only; nested/lifted contexts omit it
   * (shadowing across closure scopes would make the fact unsound there).
   */
  readonly stringLiteralLens?: ReadonlyMap<string, number>;
  /** Slice 7a (#1169f): `lowerYield` refuses a `yield` outside a generator; `lowerEarlyReturn` one inside it. */
  readonly funcKind: "regular" | "generator" | "async";
  /**
   * #4177 — the enclosing function's OWN never-written parameter facts from
   * the SAME signature resolution selection claimed the function with,
   * consumed by `proveAdditiveOperand` via `latticeAdditiveFact`. Populated
   * for the OUTER function only; lifted-closure contexts omit it (a captured
   * param could be reassigned by a sibling closure between the outer read
   * sites, which the outer-body write scan cannot see). Full soundness
   * argument: src/ir/numeric/lattice-param-facts.ts.
   */
  readonly latticeParamFacts?: LatticeParamFacts;
  /**
   * #2766 — counted-loop in-bounds proof, ported from legacy
   * `fctx.safeIndexedArrays`. Holds `"arrayVar:indexVar"` pairs proven
   * `0 <= index < array.length` for the *current loop body* (a fresh set is
   * threaded onto the body cx by `lowerForStatement`, so it naturally scopes to
   * the loop and accumulates outward through nested loops). `lowerElementAccess`
   * consults it: a proven read keeps the fast unchecked `vec.get`; every
   * unproven read falls to the SAFE bounds-checked read (no trap).
   */
  readonly safeIndexedArrays?: ReadonlySet<string>;
  /**
   * (#3931) The #2682 canonical char-read-loop proof(s) active for the CURRENT
   * loop body, keyed by receiver name — the IR twin of legacy's
   * `fctx.hoistedCharReads`. Installed by `lowerForStatement` on a fresh body
   * cx (so it scopes to the loop and nested loops accumulate outward) and
   * consulted by `matchProvenCharRead` at `recv.charCodeAt(i)` sites, which
   * may then skip the §22.1.3.3 bounds/NaN guard and read the hoisted
   * descriptor directly. Never leaks into a nested function: the recogniser
   * refuses any body containing one.
   */
  readonly provenCharReads?: ProvenCharReads;
  /**
   * #2952 slice 2 — the innermost enclosing CLAIMED loop's label, threaded
   * onto the body cx by every loop lowerer. `lowerBreakContinueStatement`
   * emits `br.label` against it (unlabeled break/continue bind the
   * innermost loop, ECMA-262 §14.8/§14.9). Absent outside loop bodies;
   * lifted-closure contexts are constructed fresh, so it never leaks
   * across function boundaries.
   */
  readonly loopLabel?: IrLabelId;
  /**
   * #2952 slice 4 — the innermost UNLABELED-`break` target: the nearest
   * enclosing loop OR switch (ECMA-262 §14.9 — break binds the nearest
   * breakable statement, while continue binds the nearest LOOP, which is
   * why this is a separate field from `loopLabel`). Loop lowerers set both
   * to the loop's label; `lowerSwitchStatement` sets only this one (a
   * `continue` inside a switch still targets the enclosing loop).
   */
  readonly breakTargetLabel?: IrLabelId;
  /**
   * #2952 slice 3 — source-label environment: maps a `LabeledStatement`'s
   * label NAME to the `IrLabelId` of the loop it labels. `break lbl` /
   * `continue lbl` resolve through this map (the id is the labeled loop's
   * own `loopLabel`, so the lowering-time depth resolver needs no new
   * machinery). Scoped to the labeled statement's own lowering — the map
   * is extended on the ctx passed INTO the labeled loop and never leaks
   * to siblings. Lifted-closure contexts are built fresh, so labels never
   * cross a function boundary (JS labels are function-local anyway).
   */
  readonly labelEnv?: ReadonlyMap<string, IrLabelId>;
  /**
   * #2952 slice 3 — a pre-allocated label id the NEXT loop lowerer must
   * adopt as its `loopLabel` instead of minting a fresh one. Set by
   * `lowerLabeledStatement` so `lbl: while (...)` gives the loop the same
   * id that `labelEnv["lbl"]` maps to. Every loop lowerer consumes it
   * exactly once and clears it on its inner contexts (a nested unlabeled
   * loop must NOT inherit the same id — labels are per-loop unique).
   */
  readonly pendingLoopLabel?: IrLabelId;
  /** (#8591) The innermost scope that disposes `using` declarations (`dynamic-disposal.ts`). */
  readonly resources?: ResourceScope;
  /**
   * (#2856) Early-return barrier. Set `true` for statement buffers where a
   * Wasm-`return`-based early exit is UNSOUND: for-of bodies (an iterator-
   * protocol drive would skip IteratorClose). Nested statements inherit this
   * barrier, matching the selector's `earlyReturnBarrierDepth`.
   */
  readonly noEarlyReturn?: boolean;
  /** (#8386) The body of an async generator, whose `await`s are marked and whose `yield` and `return` await. */
  readonly asyncGenerator?: boolean;
  /**
   * (#3142 Slice 2) The options' map, present only when lowering the `<module-init>` unit. A declared name with an
   * entry binds as a `moduleGlobal`; a name without one (a for-init's `let i`, a block's own `let`) keeps the ordinary
   * local/slot lowering.
   */
  readonly moduleBindings?: ReadonlyMap<string, ModuleBindingGlobal>;
}
