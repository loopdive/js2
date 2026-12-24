// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrBackendTargetCapability } from "./backend/legality.js";
import type { ts } from "../ts-api.js";
import type { IrClassId } from "./identity.js";
import type { IrGeneratorSelectionOptions } from "./async/generator-selection.js";
import type { IrCountedStringAppendPlan } from "./analysis/counted-string-append.js";
import type { IrClassShape } from "./nodes.js";
import type { IrImportedFunctionResolver } from "./modules/imported-functions.js";
import type { IrHostDateSnapshotResolver } from "./host/host-date.js";
import type { IrHostVoidCallbackResolver } from "./host/host-extern.js";
import type { IrPromiseDelayResolver } from "./async/promise-delay.js";
import type { IrRuntimeEvalFunctionAnswers } from "./eval/runtime-eval-boundary-plan.js";
import type { IrNativeBufferSurfacePlan } from "./arrays/native-buffer-surface.js";
import type { IrStandaloneDomCapabilityPlan } from "./dom/dom-capability-plan.js";
import type {
  IrDeclaredPrimitiveExpressionFamily,
  IrLegacyLocalClassExpressionResolver,
  IrLegacyModuleBindingResolver,
  IrLocalClassExpressionResolver,
  IrModuleBindingResolver,
  IrPrimitiveExpressionFamily,
} from "./modules/module-bindings.js";
import type { IrFnctorSelectionAdmissionResolver, TypeMap } from "./propagate.js";
import type { IrBackendKind } from "./analysis/backend-legality.js";
import type { IrArrayElementFamily } from "./array-methods/element-family.js";
import type { IrProgramCallableUse } from "./prepared-program/program-callable-bindings.js";

export interface IrSelectionOptions extends IrAsyncSelectionOptions, IrGeneratorSelectionOptions {
  /** Exact whole-program fixed-target call evidence for M1A. */
  readonly resolveProgramCallableUse?: (call: ts.CallExpression) => IrProgramCallableUse | undefined;
  /** Exact stable same-source function bindings, only at property receiver sites. */
  readonly functionObjectValues?: IrImportedFunctionResolver;
  readonly functionMemberClosures?: import("./functions/function-member-closure-plan.js").IrFunctionMemberClosures;
  readonly experimentalIR?: boolean;
  /**
   * Exact shared #3518 proof for a counted string append loop. When omitted,
   * the selector retains the historical checker-free direct-path deferral.
   */
  readonly planCountedStringAppend?: (loop: ts.ForStatement) => IrCountedStringAppendPlan | null;
  /** When true, the returned selection includes a `fallbacks` array listing
   *  every top-level FunctionDeclaration that the selector did NOT claim
   *  along with the reason it was rejected. Off by default — populating
   *  this list adds a small per-function overhead. */
  readonly trackFallbacks?: boolean;
  /**
   * Authoritative direct-callable projection for an unannotated parameter
   * whose source call sites establish a concrete scalar slot. The selector
   * consumes that decision instead of widening the parameter to `dynamic` and
   * withdrawing later on type parity.
   */
  readonly resolveImplicitParamType?: (
    parameter: ts.ParameterDeclaration,
  ) => "f64" | "bool" | "string" | "object" | "dynamic" | undefined;
  /** Exact #3521 parseInt/parseFloat native-string boundary call sites. */
  readonly fnctorNativeStringBoundary?: (call: ts.CallExpression) => boolean;
  /** Exact #3521 global underscore replacement inside the linked parser. */
  readonly fnctorNativeStringReplace?: (call: ts.CallExpression) => boolean;
  /**
   * Exact legacy callable-ABI proof for an unannotated parameter projected as
   * the ordinary non-fast numeric vec. General object/any evidence is not
   * sufficient for the module numeric-array direct-call bridge.
   */
  readonly implicitParamUsesNumericVecAbi?: (parameter: ts.ParameterDeclaration) => boolean;
  /**
   * (#4612) True when the LEGACY backend has ALREADY registered this
   * unannotated position with a carrier the IR's `dynamic` cannot equal.
   *
   * The `dynamic` verdict below is only sound because the IR's dynamic carrier
   * is by construction the same one legacy gives the same declaration
   * (`resolvePositionType`'s dynamic arm in codegen/index.ts says so). #4155
   * broke that equality for one family: legacy refines an unannotated position
   * whose checker type is an approved-standalone function-style-constructor
   * instance to that fnctor's reserved struct, which the IR — reading the
   * propagated lattice, not the checker — never sees. Claiming such a position
   * as dynamic guarantees a POST-claim `abi-signature-parity` withdrawal (plus
   * a #3551 caller cascade); declining here keeps it a pre-claim decline.
   *
   * Pass a `ts.ParameterDeclaration` for a parameter position, or the owning
   * declaration for the return position. Provided by the real-compile call
   * site, which owns the registered legacy signatures; bare selector callers
   * omit it and keep the historical behaviour.
   */
  readonly dynamicCarrierDivergesFromLegacy?: (position: ts.Node) => boolean;
  /**
   * (#7106 item 1) Does legacy's REGISTERED signature carry plain externref
   * in this JSDoc-typed parameter position? Consulted only for
   * `jsDocParamIsExternrefCandidate` positions; `undefined`/false keeps the
   * selector's prior (syntactic) answer. Reads the same artifact the
   * `abi-signature-parity` guard compares against.
   */
  readonly jsDocParamLowersAsExternref?: (parameter: ts.ParameterDeclaration) => boolean;
  /**
   * (#7331) Does legacy register this unannotated function's result as the
   * dynamic carrier because a returned value's checker type is stale (a
   * binding written across domains)? The override map gives the IR function
   * that result whatever the selector resolved from the lattice.
   */
  readonly resultWidensToDynamic?: (fn: ts.FunctionLikeDeclaration) => boolean;
  /** (#7448) `jsDocParamLowersAsExternref`'s question for the function's result. */
  readonly legacyResultIsExternref?: (fn: ts.FunctionDeclaration) => boolean;
  /**
   * Standalone/WASI normally close claims over local callers. A production
   * planner may exempt a callee when its direct callable and IR overlay share
   * one fully certified ABI, making a legacy caller's pre-emitted call safe.
   */
  readonly legacyCallerAbiIsProjected?: (declaration: ts.FunctionDeclaration) => boolean;
  /** Whether this backend configuration has the runtime bridges required by
   * dynamic arithmetic, named method calls, and mutable dynamic counters. */
  readonly dynamicRuntimeBuildable?: boolean;
  /**
   * Checker-backed certification for recursive call-graph components. A
   * rejected component is kept on the direct path even when optimistic
   * propagation found a scalar-looking signature. Accepted components still
   * pass every ordinary selector shape and closure gate.
   */
  readonly recursiveTypeEvidence?: RecursiveTypeEvidence;
  /**
   * (#2856) Host-extern support — resolves a bare identifier that is NOT a
   * local/param binding to an ambient host global (`document`, `console`, …).
   * Returns the extern class name (`"Document"`, `"Console"`) when the
   * identifier's real binding (checker-resolved, so user shadowing wins) is a
   * lib `declare var` of extern-class shape that the legacy backend would
   * register (`isExternalDeclaredClass` parity); `undefined` otherwise.
   *
   * Provided by the `planIrCompilation` call sites (codegen index /
   * check-ir-fallbacks), which own a TypeChecker; select.ts stays
   * checker-free. Only consulted when `jsHostExterns` is true — the
   * capability is mode-gated via `hostExternCapability` (capability.ts):
   * standalone/wasi/strictNoHostImports defer to legacy, which routes
   * `document.*` to the existing #1472/#2907 refusal.
   */
  readonly resolveHostGlobal?: (node: ts.Identifier) => string | undefined;
  /**
   * (#2856 Capability C) Checker-backed module lexical binding resolver.
   * It returns the actual top-level VariableDeclaration, never a flat name,
   * so same-named locals/params/for-loop bindings cannot alias a module slot.
   * Passing `writeValue` additionally proves mutability and supported
   * write-side representation before the selector claims the function.
   */
  readonly resolveModuleBinding?: IrModuleBindingResolver | IrLegacyModuleBindingResolver;
  /**
   * (#3797) True only after receiver-aware named `.call` lowering and ambient
   * `__current_this` AST-to-IR binding consume the exact
   * `stableFunctionCallPlan`. Default false: the resolver may expose proof for
   * diagnostics/tests, but proof alone must not change production selection.
   */
  readonly stableFunctionCallIntegrationBuildable?: boolean;
  /** (#2856) True iff the compile targets a JS host (NOT standalone / wasi /
   *  strictNoHostImports). Gates the host-extern capability. */
  readonly jsHostExterns?: boolean;
  /**
   * (#4576) Exact checker-owned standalone DOM subtree plan. This is a
   * provider capability, not permission to enable the generic host-extern
   * surface: `jsHostExterns` remains false. The plan is all-or-nothing for its
   * source component and authorizes only its recorded AST nodes.
   */
  readonly standaloneDomCapability?: IrStandaloneDomCapabilityPlan;
  /** (#7274) The native ArrayBuffer surface plan; present only where its capability row claims. */
  readonly nativeBufferSurface?: IrNativeBufferSurfacePlan;
  /**
   * Proven primitive value family used by coercion-sensitive builtin
   * acceptance. Invalid local annotations and type assertions return
   * `undefined`; this is evidence, not receiver routing.
   */
  readonly classifyPrimitiveExpression?: (expr: ts.Expression) => IrPrimitiveExpressionFamily | undefined;
  /**
   * Declared checker family used only to route builtin-named method calls.
   * Mixed/nullable primitive unions return `primitive-union`; pure
   * class/extern and any/unknown receivers return `undefined` so they keep
   * ordinary conservative dispatch.
   */
  readonly classifyDeclaredPrimitiveExpression?: (
    expr: ts.Expression,
  ) => IrDeclaredPrimitiveExpressionFamily | undefined;
  /** (#7267) Does legacy fold this `JSON.parse(text)` at compile time? */
  readonly jsonParseFoldsAtCompileTime?: (call: ts.CallExpression) => boolean;
  /**
   * Checker-backed proof that an expression is an Array or tuple. Used to
   * keep Array prototype methods without IR producers out of the claimed set
   * while preserving same-named methods on local classes.
   */
  readonly isArrayExpression?: (expr: ts.Expression) => boolean;
  /** (#7106) An unwrapped element key's number literal type value (`const k = 0.5` → 0.5); see `staticElementKey`. */
  readonly numberLiteralTypeValue?: (expr: ts.Expression) => number | undefined;
  /**
   * (#7106) Checker proof that an identifier resolves to no user declaration:
   * the realm's own `NaN` / `Infinity` / `undefined`, not a module's
   * `const NaN = 1`, which the selector's local scope cannot see. Absent ⇒
   * the local scope alone decides.
   */
  readonly isGlobalBinding?: (node: ts.Identifier) => boolean;
  /** (#7108) Checker element family of an array receiver; absent ⇒ no array search/join claims. */
  readonly classifyArrayElementFamily?: (expr: ts.Expression) => IrArrayElementFamily | undefined;
  /** Exact pre-scanned sized-Array constructor sites for the sparse carrier. */
  readonly isHoleyArrayConstructor?: (expr: ts.NewExpression) => boolean;
  /**
   * (#7106 module-init lever A) The f64 constant a `Number.<CONST>` /
   * `Math.<CONST>` read folds to — legacy's own tables, read through the
   * bridge. Absent → the read is never folded.
   */
  readonly ambientNamespaceConstant?: (expr: ts.PropertyAccessExpression) => number | undefined;
  /**
   * (#7106 module-init lever B) Is this `Number(…)` call the source-bound
   * conversion plan from-ast lowers through `js.number.from-value` (the
   * canonical ambient `Number`, never rebound in the file; no spread)? The
   * same `prepareNumberConversionResolver` answer, so the claim is 1:1 with
   * the producer. Absent → never.
   */
  readonly preparedNumberCall?: (call: ts.CallExpression) => boolean;
  /**
   * Exact, source-qualified admission for the one future fnctor shape whose
   * constructor stores an unconditional `this.input: string`.  The resolver
   * owns declaration identity, approved/reserved gate evidence, direct-site
   * validation, and alias/reassignment/escape/collision checks.  Returning
   * `undefined` keeps this constructor on the existing Unsupported path.
   * This hook is planning-only; it does not authorize lowering by itself.
   */
  readonly resolveFnctorAdmission?: IrFnctorSelectionAdmissionResolver;
  /** Exact direct filter consumers of that sparse carrier. */
  readonly isHoleyArrayFilterCall?: (expr: ts.CallExpression) => boolean;
  /** True only when this backend owns the dedicated sparse filter provider. */
  readonly supportsHoleyArrayFilter?: boolean;
  /**
   * Checker-backed proof that an expression has the ambient lib `RegExp`
   * type. Host-free targets use it to defer `.test`/`.exec` to native
   * standalone codegen instead of selecting the host-extern IR ABI.
   */
  readonly isRegExpExpression?: (expr: ts.Expression) => boolean;
  /** (#7525) An operand whose static type has a BigInt member (`bigIntOperandOption`). */
  readonly isBigIntOperand?: (expr: ts.Expression) => boolean;
  /** (#7106 lever R) Legacy's static RegExp compiler builds this pair (`numberedRegExpPairCompiles`). */
  readonly nativeRegExpCompiles?: (pattern: string, flags: string) => boolean;
  /**
   * Checker-only ambient identity proof used by Math call selection when a
   * backend deliberately does not install the module-binding capability.
   * Absent means unproven: bare selector callers stay shadow-safe.
   */
  readonly isAmbientBinding?: (node: ts.Identifier) => boolean;
  /** True only when the active backend can resolve `Math_<method>` helpers. */
  readonly supportsSymbolicMathHelpers?: boolean;
  /** Backend owns a no-radix f64 → abstract-string formatter. */
  readonly supportsNumberToString?: boolean;
  /** Backend owns bounded-literal f64.toFixed → abstract-string formatting. */
  readonly supportsNumberToFixed?: boolean;
  /**
   * The active backend has native console output (standalone rope or WASI
   * fd_write), so the supported `console.<m>(arg)` shape has
   * something to lower to without a JS host. Read together with
   * {@link isHostFreeConsoleCallReceiver} — availability alone is not a claim
   * licence; the call shape must also be one the builder lowers.
   */
  readonly supportsNativeConsoleOutput?: boolean;
  /** (#7136) Checker proof that an operand reads a class field the IR keeps as an i32 slot. */
  readonly isNativeI32SlotRead?: (expr: ts.Expression) => boolean;
  /**
   * True when the active backend explicitly supports the selector's exact
   * literal-string `String.replace(search, replacement)` slice. Backends
   * without a matching method plan reject before claim instead of becoming a
   * build demotion.
   */
  readonly supportsLiteralStringReplace?: boolean;
  /** Backend can materialize a fixed logical-string vector. */
  readonly supportsStringArrayLiterals?: boolean;
  /**
   * (#7106 A2c) This global eval statement lowers through the runtime-eval
   * support function (`runtimeEvalOwnsGlobalEval`). Omitted means unproven, so
   * the selector leaves eval on the legacy path.
   */
  readonly supportsGlobalEval?: (call: ts.CallExpression) => boolean;
  /**
   * (#3053 U2) True iff the unified gc member-read primitive `__dyn_member_get`
   * (#3053 U0) has a SOUND body in this compile config. The gc `$AnyValue` body
   * reads via native `__extern_get` and re-boxes with the native honest
   * classifier (`$AnyString`/`$Object` shaped) — which is correct in
   * fast+standalone/wasi (uniform native value-rep) and in every non-fast
   * (externref-carrier) config (thin `__extern_get` wrapper), but NOT in
   * `fast && !standalone && !wasi` (host js-string): there the carrier is the gc
   * `$AnyValue` yet strings are host js-string externrefs, so the classifier
   * mis-tags them and the emitted body is invalid. In that ONE config the
   * selector must NOT claim a dynamic member read (a clean pre-claim rejection,
   * keeping the function in `param-/return-type-not-resolvable`) rather than
   * claim-then-demote. Provided by the real-compile call site from `ctx`; the
   * default (undefined ⇒ true) is correct for the default-host fallback path.
   */
  readonly dynMemberReadBuildable?: boolean;
  /**
   * (#7127) The module's builtin-prototype brand companion is seeded (legacy's
   * `protoMemberDirty`), so a dynamic `<Builtin>.prototype.<method>` read finds
   * the member. Undefined ⇒ false: such reads stay refused.
   */
  readonly builtinProtoCompanionSeeded?: boolean;
  /** (#7294) `<builtin>.prototype.<member>`'s kind when its support function answers it on this lane. */
  readonly builtinProtoMember?: (builtin: string, member: string, anchor: ts.Node) => "method" | "getter" | undefined;
  /**
   * (#7106 lever O) The program has a runtime-eval site that may run (the
   * boundary plan's `providerMayExecute`). Undefined ⇒ true: no fold that
   * assumes a pristine realm.
   */
  readonly runtimeEvalMayExecute?: boolean;
  /** (#7345) The runtime-eval boundary's answers for a top-level function, on a lane that measured them. */
  readonly runtimeEvalFunctions?: IrRuntimeEvalFunctionAnswers;
  /**
   * #2952 slice 5 — certify that this exact `for (head in receiver)` source
   * expression uses the non-fast dynamic externref carrier. The callback is
   * checker-backed in production and absent for bare selector callers, so the
   * new loop shape is never claimed for a typed object, a fast `$AnyValue`
   * carrier, or an unproven receiver.
   */
  readonly isDynamicForInReceiver?: (receiver: ts.Expression) => boolean;
  /** #7135: native dynamic keys can be boxed into the certified externref receiver ABI. */
  readonly nativeDynamicInBuildable?: boolean;
  /**
   * #2952 slice 6c — true only when a for-in enumerated key can be bound as an
   * `IrType.string` head VALUE, i.e. the active string carrier is the host
   * externref (`resolver.resolveString()` → `externref`). The #2964 key
   * helpers hand back an externref; a native-strings lane carries strings as
   * `(ref $AnyString)`, so the same slot could not be read as a string there.
   * Omitted ⇒ unproven ⇒ head-value uses stay on the direct path, exactly as
   * fail-closed as the slice-5 receiver certificate.
   */
  readonly forInHeadValueIsHostString?: boolean;
  /**
   * (#7106 propertyHelper) true when a for-in enumerated key can be bound as a
   * DYNAMIC head value: a native-strings lane on the non-fast carrier, where
   * the #2964 key helpers' externref IS the dynamic carrier of the key string
   * (`emitBox` of a native string is `extern.convert_any`). The head then
   * joins the move-only scan's dynamic names. propertyHelper's `isEnumerable`
   * compares the key against its dynamic `name`.
   */
  readonly forInHeadValueIsDynamicCarrier?: boolean;
  /** (#3214 A+B1) Checker-backed imports; omitted by host-free and bare selector callers. */
  readonly importedFunctions?: IrImportedFunctionResolver;
  /**
   * (#3214 B2) Checker-certified direct ambient `addEventListener` callback
   * sites. Omitted in host-free modes and bare selector callers so arrows do
   * not widen accidentally outside the production/gate shared proof.
   */
  readonly hostVoidCallbacks?: IrHostVoidCallbackResolver;
  /** Exact checker-certified ambient zero-arg Date snapshots (Calendar). */
  readonly hostDateSnapshots?: IrHostDateSnapshotResolver;
  /**
   * Exact checker-backed class descriptors built by `buildIrClassShapes`.
   * When present, selection treats this registry as authoritative for class
   * existence, fields, methods, accessors, constructor arity, and parent
   * projection. Bare selector callers may omit it and use the conservative
   * syntax mirror below.
   */
  readonly projectedClassShapes?: ReadonlyMap<string, IrClassShape>;
  /** Authoritative exact class-shape registry for member-body selection. */
  readonly projectedClassShapesById?: ReadonlyMap<IrClassId, IrClassShape>;
  /**
   * Checker-backed identity for expressions whose value is an instance of a
   * projected local class. The callback returns the declaration's exact local
   * class name, not a textual guess. Production callers can therefore carry
   * class evidence through conditionals, fields/getters, and static method
   * results; bare selector callers omit it and use the conservative syntax
   * proofs below.
   */
  readonly resolveLocalClassExpression?: IrLocalClassExpressionResolver | IrLegacyLocalClassExpressionResolver;
  /**
   * (#7106 S3a) Is `new <callee>(…)` on this identifier the PLAIN dynamic
   * constructor-value construct (legacy's ordinary `__native_construct_<N>`
   * driver), i.e. none of legacy's special arms (`%Function%` intrinsic,
   * Proxy value, bound value, runtime-eval callable, compiled fnctor) claim
   * the site? Absent → the selector never admits a dynamic construct.
   */
  readonly dynamicConstructCalleeIsPlain?: (callee: ts.Identifier) => boolean;
  /**
   * (#7106 S3c) The strictness of `fn`'s code when the IR may read its own
   * `this` through `dyn.current_this` — legacy's receiver ladder, on the
   * host-free lanes, for the self-guarded constructor shape. Undefined → `this`
   * stays legacy-only in `fn`. The lowering asks the same question.
   */
  readonly functionThisStrictness?: (fn: ts.FunctionDeclaration) => boolean | undefined;
  /**
   * (#7260) A top-level function's code strictness, the same answer the
   * lowering is told (`functionCodeStrict`). The local-receiver element store
   * is admitted in sloppy code only, because the strict `__dyn_member_set`
   * throws for exotic receivers (#7270).
   */
  readonly functionCodeStrictness?: (fn: ts.FunctionDeclaration) => boolean;
  /**
   * (#7106 S3c) May the IR use `ident` as a self-guarded constructor VALUE —
   * `new F(…)` through `dyn.construct`, `x instanceof F` through
   * `dyn.instanceof_fn`? Absent → never.
   */
  readonly selfGuardedConstructorValue?: (ident: ts.Identifier) => boolean;
  /**
   * (#7106 compareArray.format) May the IR claim `call`, an
   * `Array.prototype.<method>.call(recv, …)` borrow, for the
   * `__ir_arr_borrow_<m>_<n>` wrapper codegen builds from legacy's borrow
   * compiler? Codegen answers whether legacy builds `method` host-free and,
   * when `resultReachesTypedSlot`, whether legacy's typing of the borrow is one
   * the IR's dynamic carrier reaches. The lane is the
   * `dynamic-method-call-wrapper` capability. Absent → never.
   */
  readonly arrayPrototypeBorrow?: (call: ts.CallExpression, method: string, resultReachesTypedSlot: boolean) => boolean;
  /**
   * (#7106) Does legacy lower this `<value> instanceof <parameter>` through its
   * generic runtime operator (`__instanceof_dynamic` + throw guard), the tail
   * `dyn.instanceof` reproduces? Absent → never.
   */
  readonly dynamicInstanceOfAtLegacyParity?: (site: ts.BinaryExpression) => boolean;
  /**
   * (#7128 S1) Does legacy keep this `var <id> = {}` an open `$Object` — an
   * externref slot with no widened struct? Absent → no open-carrier literal.
   */
  readonly isOpenObjectBinding?: (decl: ts.VariableDeclaration) => boolean;
  /**
   * The backend that builds the selection (`IrBackendTargetProfile.backend`):
   * a string method is claimed only where its plan exists. Absent: WasmGC.
   */
  readonly backendTargetProfile?: { readonly backend: IrBackendKind };
  /**
   * #3529 P1/P4 structural target-capability seam. P1 stays independent of
   * backend/legality.ts; P4 wires its exported capability predicate here.
   * An explicit false prevents an ambient Date snapshot from being claimed
   * even if its checker shape is otherwise exact.
   */
  readonly supportsBackendCapability?: (capability: IrBackendTargetCapability) => boolean;
  /**
   * #3787 exact global String-constructor identity. This is separate from the
   * declaration-file-only ambient predicate because allowJs programs can be
   * compiled without lib declarations, leaving a genuine global unresolved.
   */
  readonly isAmbientStringBinding?: (node: ts.Identifier) => boolean;
  /**
   * (#2856 async-delay slice) Exact checker-certified
   * `new Promise<number>((resolve) => { setTimeout(...); })` construction.
   * Omitted by bare-selector and host-free/M0 callers, so generic arrow/new
   * selection remains unchanged outside the one production proof.
   */
  readonly promiseDelays?: IrPromiseDelayResolver;
}

/** @internal Exact-subject entry used by the structural selector orchestration. */
export interface IrStructuralSelectorAccessorAbiEvidence {
  readonly params: readonly ("dynamic" | undefined)[]; // undefined → ordinary resolution (#7223)
  readonly returnType: "string" | "void" | "dynamic" | undefined;
  readonly fallbackReturnType?: "f64" | "string"; // (#7227) only when resolution fails, host-free lanes
}

/** Async-specific selector evidence supplied by the codegen preparation layer. */
export interface IrAsyncSelectionOptions {
  /** Enables the shared CPS/IR async producer for this backend. */
  readonly supportsAsyncIr?: boolean;
  /** Authoritative verdict from the single converged async engine. */
  readonly asyncEngineClaims?: (fn: ts.FunctionLikeDeclaration) => boolean;
  /** Exact producer proof for a real suspension represented by IrAsyncPlan. */
  readonly canPrepareSuspendingAsync?: (fn: ts.FunctionLikeDeclaration) => boolean;
  /** True when shared analysis finds at least one non-static await. */
  readonly asyncHasRealSuspension?: (fn: ts.FunctionLikeDeclaration) => boolean;
  /** Exact Promise<number>[] pending-vector representation proof. */
  readonly preparedAsyncPromiseVectorLocal?: (declaration: ts.VariableDeclaration) => boolean;
  /** Exact pending-Promise producer call owned by a prepared prefix. */
  readonly preparedAsyncThenableCall?: (call: ts.CallExpression) => boolean;
  /** Exact awaited Promise.all call owned by a prepared continuation. */
  readonly preparedAsyncPromiseAllCall?: (call: ts.CallExpression) => boolean;
  /** Exact ambient Date.now call owned by the final prepared main. */
  readonly preparedAsyncDateNowCall?: (call: ts.CallExpression) => boolean;
}

export type RecursiveTypeEvidenceReason =
  | "ambiguous"
  | "polymorphic"
  | "escaping"
  | "higher-order"
  | "conflicting"
  | "any-based"
  | "unsupported";

export interface RecursiveTypeEvidenceDecision {
  readonly accepted: boolean;
  readonly component: readonly string[];
  readonly reason?: RecursiveTypeEvidenceReason;
  readonly detail?: string;
}

export interface RecursiveTypeEvidence {
  /** TypeMap entries for certified recursive functions only. */
  readonly typeMap: TypeMap;
  /** One decision for every member of every recursive SCC. */
  readonly decisions: ReadonlyMap<string, RecursiveTypeEvidenceDecision>;
  /**
   * Checker Type objects for expressions whose ordinary JS checker type is
   * `any`, but whose scalar kind was independently certified by the SCC fixed
   * point. Consumers overlay these narrowly; the source AST is untouched.
   */
  readonly checkerTypeOverrides: ReadonlyMap<ts.Node, ts.Type>;
}
