// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrBindingId, IrClassId, IrSourceId, IrUnitId } from "./identity.js";
import type { IrHostDateSnapshotGetter } from "./core/date-callables.js";
import {
  closureSignatureEquals,
  type IrConst,
  type IrClassShape,
  type IrClosureSignature,
  type IrFuncRef,
  type IrGlobalRef,
  type IrType,
} from "./nodes.js";
import type { IrCountedStringAppendPlan } from "./analysis/counted-string-append.js";
import type { IrCountedStringAppendSiteId } from "./strings/counted-string-append-provenance.js";
import {
  requireIrPlanningOwnerUnitId,
  requireIrPlanningSourceId,
  type IrLegacyUnitProjection,
  type IrPlanningIdentityContext,
} from "./planning-identity.js";
import type { IrPromiseDelayLoweringPlans } from "./async/promise-delay-lowering.js";
import type { IrFnctorArgumentProjection } from "./classes/fnctor-argument-projection.js";
import type { IrFnctorShape } from "./fnctor-abi.js";
import type { FuncHandle, FuncTypeDef, ValType, WasmFunction } from "./types.js";
import { sameIrCallableBinding } from "./callable-bindings.js";
import type { IrIdentityImportedFunctionResolver } from "./modules/imported-functions.js";
import { ts } from "../ts-api.js";
import { requireCompilerTimerShimPlan } from "./async/timer-shim-lowering.js";

import type { StringMethodPlan } from "./strings/string-method-surface.js";
import type { LiteralDynamicCodeResolver } from "./eval/literal-dynamic-code-lowering.js";
import type { SourceClosureInvocationPlan } from "./functions/source-closure-invocation.js";
import type { RealmStringFunctionName } from "../shared/contracts/realm-string-functions.js";
import type { RegExpBuildCapability } from "./regexp/regexp-literal-admission.js";
import type { RegExpCarrierMethod } from "../shared/regexp-static.js";
import type { ModuleInitResolver } from "./modules/module-init-chunk-lowering.js";
import type * as annexB from "./functions/annexb-block-function-lowering.js";
import type { Encoding } from "./analysis/encoding.js";
import type { PreparedAsyncFromAstResolver } from "./async/async-from-ast.js";
import type { IrStandaloneDomOperation } from "./dom/dom-capability-plan.js";
import type { IrNativeBufferOperation } from "./arrays/native-buffer-surface.js";
import type { IrVecLowering } from "./lower.js";
import type { ScriptVarModel } from "../shared/var-declaration-lists.js";
import type { ObjectStaticCapability } from "./objects/object-statics.js";
import type { UnboundGlobalName } from "./realm/builtin-global-binding.js";
import type {
  IrAmbientGlobalFunctionCapability,
  IrAmbientGlobalFunctionName,
} from "./realm/ambient-global-function-call.js";
import type { TopLevelThisPlan } from "./functions/this-binding.js";
import type { ClassValueResolver } from "./classes/class-values.js";
import type { SealedSites } from "./classes/sealed-instances.js";
import type { SealedProgram } from "./classes/sealed-program.js";
import type { LocalDeclaration } from "./dynamic/source-dynamic-locals.js";
import type { VectorNumberResolver } from "./dynamic/vector-number-uses.js";
import type { VectorMethodResolver } from "./arrays/vector-method-lowering.js";
import type { NumberBufferResolver } from "./arrays/number-buffer-lowering.js";
import type { MayBeBigInt } from "./numeric/i32-pure-bitwise.js";

export interface IrImportedOptionalParamPlan {
  readonly constantDefault?:
    | { readonly kind: "f64"; readonly value: number }
    | { readonly kind: "i32"; readonly value: number };
  readonly hasExpressionDefault?: boolean;
}

export interface IrImportedCallLoweringPlan {
  /** Module-body source-unit import or the compiler-owned timer shim. */
  readonly source: "module-import" | "compiler-timer-shim";
  readonly ownerUnitId: IrUnitId;
  readonly ownerName: string;
  /** Exact source-unit target. `name` is diagnostic/adapter metadata only. */
  readonly target: IrFuncRef;
  readonly params: readonly IrType[];
  readonly returnType: IrType | null;
  readonly optionalParams: ReadonlyMap<number, IrImportedOptionalParamPlan>;
  readonly needsArgc: boolean;
  /** Exact runtime argc state; present iff {@link needsArgc} is true. */
  readonly argcGlobal?: IrGlobalRef;
}

export function requireValidImportedCallTarget(plan: IrImportedCallLoweringPlan): void {
  if (plan.source === "compiler-timer-shim") {
    requireCompilerTimerShimPlan(plan);
    return;
  }
  if (plan.target.binding.kind !== "unit") {
    throw new Error(`ir/from-ast: imported source call target ${plan.target.name} is not backed by an exact unit`);
  }
}

export interface IrTopLevelFunctionValueLoweringPlan {
  /** Prepared canonical lazy accessor; absent only for historical plans. */
  readonly accessor?: IrFuncRef;
  /** This exact identifier is certified as a function-object property receiver. */
  readonly objectReceiver?: boolean;
  readonly ownerUnitId: IrUnitId;
  readonly ownerName: string;
  /** Exact source-unit function whose value is being materialized. */
  readonly target: IrFuncRef;
  readonly signature: IrClosureSignature;
  /** Exact compiler-owned trampoline used by `closure.new`. */
  readonly trampoline: IrFuncRef;
  /** Exact compiler-owned singleton storage. */
  readonly cacheGlobal: IrGlobalRef;
  /** Compatibility label for the legacy singleton allocator/preflight. */
  readonly cacheGlobalName: string;
}

export interface IrDirectCallSignature extends IrClosureSignature {
  /** The ordinary source function returns no expression on any path. */
  readonly returnsImplicitUndefined?: true;
  /**
   * (#7844) The unit takes its `new.target` as a leading parameter before `params` (`newTargetParameter`): a direct
   * call passes `undefined`, its trampoline the take of [[Construct]]'s record.
   */
  readonly leadingNewTarget?: true;
  /**
   * (#8124) The unit takes its own function object as a leading parameter before `params`: a class generator method,
   * whose generator objects inherit that object's `prototype` (`generator-closures.ts`). Only its trampoline calls it.
   */
  readonly leadingFunctionObject?: true;
  /**
   * (#8167) A derived class's constructor takes its frame as leading parameters before `params`: the heritage, the
   * object `new` made, its `new.target` and, where it has one, the record of its `this` binding
   * (`derived-constructors.ts`): this many. Only its trampoline calls it.
   */
  readonly leadingDerivedFrame?: number;
  /**
   * (#8385) A class member whose code refers to a private name, or a derived constructor that runs an initializer unit,
   * takes its class's record as a leading parameter before `params` (`class-record.ts`). Only its trampoline calls it.
   */
  readonly leadingClassRecord?: true;
}

/** Exact direct-call plan for one certified AST call site. */
export interface IrDirectCallLoweringPlan {
  readonly ownerUnitId: IrUnitId;
  /** Exact closed-union callable target. `name` is adapter metadata only. */
  readonly target: IrFuncRef;
  readonly signature: IrDirectCallSignature;
}

/** Already-validated callable target supplied by integration planning. */
export interface IrDirectCallTarget {
  readonly target: IrFuncRef;
  readonly signature: IrClosureSignature;
}

/** Exact source callable record retained by a prepared fnctor projection. */
export interface IrFnctorSourceCallablePlan {
  readonly handle: FuncHandle;
  readonly func: WasmFunction;
  readonly typeIdx: number;
  readonly type: FuncTypeDef;
}

/** One authenticated native-string argument crossing into a runtime builtin. */
export interface IrFnctorNativeStringBoundaryPlan {
  readonly kind: "fnctor-native-string-boundary";
  readonly ownerUnitId: IrUnitId;
  readonly sourceId: IrSourceId;
  readonly sourceFile: ts.SourceFile;
  readonly call: ts.CallExpression;
  readonly builtin: "parseInt" | "parseFloat";
  readonly argumentIndex: 0;
  readonly argument: ts.Expression;
  readonly target: IrFuncRef;
  readonly signature: IrClosureSignature;
}

export interface IrFnctorFieldReadPlan {
  readonly access: ts.PropertyAccessExpression;
  readonly fieldName: "input";
}

/**
 * Exact late #3521 preparation joining retained syntax, the observed fnctor
 * ABI, and the current source-callable slots. The optional consumer side is
 * deliberately absent for the compatibility harness, which only provides
 * the earlier readNumber-side records.
 */
export interface IrFnctorParameterPreselectionPlan {
  readonly kind: "fnctor-parameter-preselection";
  readonly projection: IrFnctorArgumentProjection;
  readonly shape: IrFnctorShape;
  readonly selectorKind: "object";
  readonly overrideType: IrType;
  readonly ownerUnitId: IrUnitId;
  readonly parameterDeclaration: ts.ParameterDeclaration;
  readonly parameterIndex: 0;
  readonly fieldReads: readonly IrFnctorFieldReadPlan[];
  readonly stringSliceCall: ts.CallExpression;
  readonly valueConsumerCall: ts.CallExpression;
  /** Exact `/\_/g` replacement inside the linked numeric parser. */
  readonly nativeStringReplaceCall?: ts.CallExpression;
  readonly physical: {
    readonly instanceCarrier: ValType;
    readonly fieldCarrier: ValType;
    readonly fieldIndex: number;
    readonly fieldRefinement: "nullable-native-string";
  };
  readonly preselection: IrFnctorSourceCallablePlan;
  readonly valueConsumer?: {
    readonly unitId: IrUnitId;
    readonly declaration: ts.FunctionDeclaration;
    readonly parameterDeclaration: ts.ParameterDeclaration;
    readonly parameterIndex: 0;
    readonly parameterPhysicalType: ValType;
    readonly signature: IrClosureSignature;
    readonly preselection: IrFnctorSourceCallablePlan;
  };
  readonly nativeStringBoundaries?: readonly IrFnctorNativeStringBoundaryPlan[];
}

/**
 * Build exact-node direct-call plans without deriving identity from a label.
 * The target map is authoritative and must already contain a structural
 * source-unit or provider reference; this helper never manufactures one from
 * the legacy lookup label.
 */
export function collectIrDirectCallLoweringPlans(
  root: ts.Node,
  ownerUnitId: IrUnitId,
  targetsByLegacyName: ReadonlyMap<string, IrDirectCallTarget>,
): ReadonlyMap<ts.CallExpression, IrDirectCallLoweringPlan> {
  const plans = new Map<ts.CallExpression, IrDirectCallLoweringPlan>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const certified = targetsByLegacyName.get(node.expression.text);
      if (certified) {
        plans.set(node, {
          ownerUnitId,
          target: certified.target,
          signature: certified.signature,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return plans;
}

export interface IrIdentityDirectCallCollectionOptions {
  readonly identityContext: IrPlanningIdentityContext;
  readonly resolver: IrIdentityImportedFunctionResolver;
  readonly activeOwnerUnitIds: ReadonlySet<IrUnitId>;
  readonly signaturesByUnitId: ReadonlyMap<IrUnitId, IrClosureSignature>;
  readonly targetsByLegacyName: ReadonlyMap<string, IrDirectCallTarget>;
}

function directCallIdentityMismatch(detail: string): never {
  throw new Error(`ir/direct-call identity: ${detail}`);
}

/**
 * The children `forEachChild` visits under one AST parent. Parsed nodes are
 * immutable, so the set is computed once per parent: a module initializer
 * checks every top-level statement against the same source file, which would
 * otherwise rescan all its statements per check.
 */
const retainedChildren = new WeakMap<ts.Node, ReadonlySet<ts.Node>>();

function retainedChildrenOf(parent: ts.Node): ReadonlySet<ts.Node> {
  let children = retainedChildren.get(parent);
  if (children === undefined) {
    const collected = new Set<ts.Node>();
    ts.forEachChild(parent, (child) => void collected.add(child));
    retainedChildren.set(parent, (children = collected));
  }
  return children;
}

function requireExactDirectCallAst(node: ts.Node, sourceFile: ts.SourceFile, label: string): void {
  if (node.getSourceFile() !== sourceFile) {
    directCallIdentityMismatch(`${label} is detached from exact source ${sourceFile.fileName}`);
  }
  for (let current = node; current !== sourceFile; ) {
    const parent = current.parent;
    if (!parent || !retainedChildrenOf(parent).has(current)) {
      directCallIdentityMismatch(`${label} is a copied or stale AST node in ${sourceFile.fileName}`);
    }
    current = parent;
  }
}

function requireActiveDirectCallTerminal(
  identityContext: IrPlanningIdentityContext,
  activeOwnerUnitIds: ReadonlySet<IrUnitId>,
  unitId: IrUnitId,
  role: "owner" | "target",
) {
  const terminal = identityContext.terminalByUnitId.get(unitId);
  if (
    !activeOwnerUnitIds.has(unitId) ||
    terminal === undefined ||
    identityContext.unitByUnitId.get(unitId) !== terminal ||
    terminal.terminal !== true ||
    terminal.terminalOwnerId !== unitId
  ) {
    directCallIdentityMismatch(`${role} ${unitId} is not an exact active self-owned terminal`);
  }
  return terminal;
}

/** Structural equality for duplicate producers of one exact direct-call AST site. */
export function irDirectCallLoweringPlanEquals(
  left: IrDirectCallLoweringPlan,
  right: IrDirectCallLoweringPlan,
): boolean {
  return (
    left.ownerUnitId === right.ownerUnitId &&
    left.target.name === right.target.name &&
    sameIrCallableBinding(left.target.binding, right.target.binding) &&
    closureSignatureEquals(left.signature, right.signature)
  );
}

/**
 * Collect source-unit calls through exact AST, owner, checker, and inventory
 * identity. The legacy-name map is only a projection after the checker has
 * authenticated the target; it never selects a target by identifier text.
 */
export function collectIrDirectCallLoweringPlansByIdentity(
  root: ts.Node,
  ownerUnitId: IrUnitId,
  options: IrIdentityDirectCallCollectionOptions,
): ReadonlyMap<ts.CallExpression, IrDirectCallLoweringPlan> {
  const { identityContext, resolver, activeOwnerUnitIds, signaturesByUnitId, targetsByLegacyName } = options;
  const owner = requireActiveDirectCallTerminal(identityContext, activeOwnerUnitIds, ownerUnitId, "owner");
  const sourceFile = identityContext.sourceFileBySourceId.get(owner.sourceId);
  if (!sourceFile || identityContext.sourceIdBySourceFile.get(sourceFile) !== owner.sourceId) {
    directCallIdentityMismatch(`owner ${ownerUnitId} has no exact source object for ${owner.sourceId}`);
  }
  if (requireIrPlanningSourceId(identityContext, sourceFile) !== owner.sourceId) {
    directCallIdentityMismatch(`root for ${ownerUnitId} is detached from its exact source ${owner.sourceId}`);
  }
  requireExactDirectCallAst(root, sourceFile, `root for ${ownerUnitId}`);

  const plans = new Map<ts.CallExpression, IrDirectCallLoweringPlan>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      requireExactDirectCallAst(node, sourceFile, `call at ${node.pos}`);
      const actualOwnerUnitId = requireIrPlanningOwnerUnitId(identityContext, node);
      if (actualOwnerUnitId === ownerUnitId) {
        const resolved = resolver.resolveTopLevelFunctionValueTarget(node.expression);
        if (resolved) {
          const retained = targetsByLegacyName.get(resolved.targetName);
          if (retained) {
            const target = requireActiveDirectCallTerminal(
              identityContext,
              activeOwnerUnitIds,
              resolved.targetUnitId,
              "target",
            );
            const targetSourceFile = identityContext.sourceFileBySourceId.get(target.sourceId);
            const expectedSignature = signaturesByUnitId.get(resolved.targetUnitId);
            if (
              target.sourceId !== owner.sourceId ||
              targetSourceFile !== sourceFile ||
              resolved.declaration.getSourceFile() !== sourceFile ||
              identityContext.declarationByUnitId.get(resolved.targetUnitId) !== resolved.declaration ||
              identityContext.unitIdByDeclaration.get(resolved.declaration) !== resolved.targetUnitId ||
              retained.target.binding.kind !== "unit" ||
              retained.target.binding.unitId !== resolved.targetUnitId ||
              retained.target.name !== resolved.targetName ||
              expectedSignature === undefined ||
              !closureSignatureEquals(retained.signature, expectedSignature)
            ) {
              directCallIdentityMismatch(
                `target ${resolved.targetName} at ${sourceFile.fileName}:${node.pos} disagrees with its retained source identity`,
              );
            }
            plans.set(node, {
              ownerUnitId,
              target: retained.target,
              signature: retained.signature,
            });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return plans;
}

export interface IrHostVoidCallbackLoweringPlan {
  readonly ownerUnitId: IrUnitId;
  readonly ownerName: string;
  readonly signature: IrClosureSignature;
  readonly captureNames: ReadonlySet<string>;
  /** Exact source-order lift ordinal collision-proved before integration. */
  readonly liftedOrdinal: number;
  /** This exact plan is owned by the dedicated standalone DOM dispatcher. */
  readonly standaloneDomReusable?: true;
}

export type { IrHostDateSnapshotGetter } from "./core/date-callables.js";

/** Exact checker-certified zero-argument ambient Date snapshot construction. */
export interface IrHostDateSnapshotLoweringPlan {
  readonly ownerUnitId: IrUnitId;
  readonly ownerName: string;
  /** Target-selected clock callable; host stays ambient, standalone carries exact embedder provenance. */
  readonly target: IrFuncRef;
}

/** Exact getter use tied to one certified snapshot carrier. */
export interface IrHostDateGetterLoweringPlan extends IrHostDateSnapshotLoweringPlan {
  readonly snapshot: ts.NewExpression;
  readonly getter: IrHostDateSnapshotGetter;
}

/** Source/unit/provider authority for one exact counted-string loop. */
export interface IrCountedStringAppendLoweringPlan {
  readonly ownerUnitId: IrUnitId;
  readonly sourceId: IrSourceId;
  readonly siteId: IrCountedStringAppendSiteId;
  readonly sourceFile: ts.SourceFile;
  readonly syntaxPlan: IrCountedStringAppendPlan;
  readonly provider: IrFuncRef;
}

/** Final preparation receipt; its digest includes provider-bound IR. */
export interface PreparedCountedStringAppendReceipt {
  readonly siteId: IrCountedStringAppendSiteId;
  readonly plan: IrCountedStringAppendLoweringPlan;
  readonly finalInstructionDigest: string;
}

/** One module binding's legacy storage, optionally tied to an exact terminal owner. */
export interface ModuleBindingGlobal {
  readonly ownerUnitId?: IrUnitId;
  /** Exact source-owned value storage. */
  readonly globalRef: IrGlobalRef;
  /** Exact source-owned TDZ state, when legacy storage tracks it. */
  readonly tdzGlobalRef: IrGlobalRef | null;
  /** Compatibility labels retained only for preflight and diagnostics. */
  readonly globalName: string;
  readonly tdzGlobalName: string | null;
  readonly type: IrType;
  /** Explicit provider provenance for an externref that is not generic host authority. */
  readonly capability?: "dom";
  /** Exact owner-qualified proof that this use executes only after Wasm start. */
  readonly omitTdzReadCheck?: true;
}

export interface IrIntegrationLoweringPlans {
  readonly identityContext: IrPlanningIdentityContext;
  /** Checker authority retained for exact source-unit direct-call reconciliation. */
  readonly directCallResolver?: IrIdentityImportedFunctionResolver;
  /** Exact late #3521 fnctor parameter projection, when fully prepared. */
  readonly fnctorParameterPreselection?: IrFnctorParameterPreselectionPlan;
  /** Exact native-string runtime boundaries owned by that projection. */
  readonly fnctorNativeStringBoundaries?: ReadonlyMap<ts.CallExpression, IrFnctorNativeStringBoundaryPlan>;
  /** Build-time callback that revalidates the mutable fnctor join. */
  readonly fnctorParameterPreselectionIsCurrent?: () => boolean;
  /**
   * (#7106 module-init lever B) The overlay's source-bound `Number(v)`
   * conversion plan — built once per compile, carried to integration so the
   * selector option and the from-ast resolver answer from the same instance.
   */
  readonly preparedNumberCall?: (call: ts.CallExpression) => boolean;
  /** Exact projected classes used by class-member body integration. */
  readonly classShapesById?: ReadonlyMap<IrClassId, IrClassShape>;
  /** Exact active terminal owners behind the remaining name-keyed integration API. */
  readonly ownerProjection: IrLegacyUnitProjection;
  readonly ownerUnitIdByLegacyName: ReadonlyMap<string, IrUnitId>;
  readonly signaturesByUnitId: ReadonlyMap<IrUnitId, IrClosureSignature>;
  /** Exact callable signatures used to authenticate source direct-call sites. */
  readonly directCallSignaturesByUnitId?: ReadonlyMap<IrUnitId, IrClosureSignature>;
  readonly directCalls: ReadonlyMap<ts.CallExpression, IrDirectCallLoweringPlan>;
  readonly importedCalls: ReadonlyMap<ts.CallExpression, IrImportedCallLoweringPlan>;
  readonly topLevelFunctionValues: ReadonlyMap<ts.Identifier, IrTopLevelFunctionValueLoweringPlan>;
  readonly functionMemberClosures?: import("./functions/function-member-closure-plan.js").IrFunctionMemberClosures;
  readonly hostVoidCallbacks: ReadonlyMap<ts.ArrowFunction, IrHostVoidCallbackLoweringPlan>;
  readonly hostDateSnapshots: ReadonlyMap<ts.NewExpression, IrHostDateSnapshotLoweringPlan>;
  readonly hostDateGetters: ReadonlyMap<ts.CallExpression, IrHostDateGetterLoweringPlan>;
  readonly countedStringAppends?: ReadonlyMap<ts.ForStatement, IrCountedStringAppendLoweringPlan>;
  readonly promiseDelays: IrPromiseDelayLoweringPlans;
  /** Exact engine-activated source owners admitted by the async-plan producer. */
  readonly suspendingAsyncUnitIds: ReadonlySet<IrUnitId>;
  /**
   * Exact post-Wasm-start proof: these owners cannot execute until their
   * source-owned lexical globals have completed module initialization.
   */
  readonly postWasmStartTdzSafeBindingsByOwnerUnitId?: ReadonlyMap<IrUnitId, ReadonlySet<IrBindingId>>;
}

export function requireMatchingLoweringPlanOwner(
  planKind:
    | "direct call"
    | "imported call"
    | "top-level function value"
    | "host void callback"
    | "host Date snapshot"
    | "host Date getter"
    | "counted string append"
    | "module binding",
  planOwnerUnitId: IrUnitId,
  activeOwnerUnitId: IrUnitId | undefined,
  funcName: string,
): void {
  const ownerKind = planKind === "module binding" ? "structural module binding" : `${planKind} plan`;
  if (activeOwnerUnitId === undefined) {
    throw new Error(`ir/from-ast: ${ownerKind} cannot be consumed without an authoritative ownerUnitId (${funcName})`);
  }
  if (planOwnerUnitId !== activeOwnerUnitId) {
    const staleOwnerKind = planKind === "module binding" ? "module-binding" : `${planKind} plan`;
    throw new Error(
      `ir/from-ast: stale ${staleOwnerKind} owner ${planOwnerUnitId} does not match ${activeOwnerUnitId} (${funcName})`,
    );
  }
}

export function requireMatchingModuleBindingOwner(
  binding: ModuleBindingGlobal,
  activeOwnerUnitId: IrUnitId | undefined,
  funcName: string,
): void {
  if (binding.ownerUnitId !== undefined) {
    requireMatchingLoweringPlanOwner("module binding", binding.ownerUnitId, activeOwnerUnitId, funcName);
  }
}

/**
 * Slice 10 (#1169i) — the from-ast view of one extern-class entry. Mirrors
 * `ExternClassInfo` from `src/codegen/context/types.ts` but limits the
 * surface to what the from-ast layer needs to validate `new ExternClass(...)`,
 * `recv.method(...)`, and property access on extern-class receivers.
 *
 * Methods carry the LEGACY-registered signature shape: `params[0]` is the
 * receiver `externref` and `params[1..]` are the user args. The from-ast
 * lowerer slices off the receiver when matching call args against
 * `params.slice(1)`. Slicing here keeps the from-ast logic dispatch-free.
 */
export interface IrExternClassMeta {
  readonly className: string;
  /** Exact legacy/import registry prefix; may differ for namespaces. */
  readonly importPrefix: string;
  readonly constructorParams: readonly ValType[];
  readonly methods: ReadonlyMap<string, { readonly params: readonly ValType[]; readonly results: readonly ValType[] }>;
  readonly properties: ReadonlyMap<string, { readonly type: ValType; readonly readonly: boolean }>;
}

/**
 * Slice 6 part 4 refactor (#1185): a narrowed view of `IrLowerResolver`
 * restricted to the methods the AST→IR build phase actually consults.
 * Threading this subset through `LowerCtx` retires per-feature shortcuts
 * (`nativeStrings: boolean`, `anyStrTypeIdx: number`,
 * `inferVecElementValTypeFromContext`, etc.) without forcing the full
 * resolver — including its lazy struct registries that don't exist
 * yet at Phase-1 build time — into the from-ast layer.
 *
 * Phase-1 callable methods only:
 *   - `resolveString()` — `IrType.string` ValType (extern vs native struct ref)
 *   - `resolveVec(valType)` — vec struct shape recovery
 *
 * (#2955) The raw `nativeStrings()` mode discriminator is deliberately NOT
 * on this interface anymore: every former from-ast mode read is now a
 * narrow resolver-owned capability/rep/strategy query (`stringIsExternref`,
 * `hasHostNumberToString`, `stringMethodPlan`,
 * `stringForOfPlan`). Keeping the raw discriminator off the front-end
 * surface makes a new representation-polymorphic IR-build branch a compile
 * error instead of a drift channel. (`IrLowerResolver` still carries it —
 * the lower side legitimately owns mode knowledge.)
 *
 * Slice 10 (#1169i) adds:
 *   - `getExternClassInfo(name)` — extern-class metadata for slice-10
 *     lowering of `new ExternClass(...)`, `recv.method(...)`, and
 *     property access on extern-class receivers. Returns undefined if
 *     `name` isn't a registered extern class.
 *
 * The full `IrLowerResolver` (in `src/ir/lower.ts`) extends this and
 * adds Phase-3 methods like `resolveObject`, `resolveClass`,
 * `resolveClosure`. Those depend on registries that aren't populated
 * until Phase 3, so from-ast doesn't see them.
 */
/**
 * (#7260, #7354 C2) The strictness of a piece of code (`functionCodeStrict`, a dynamic PutValue's failure rule) and,
 * for a function that reads its own `this` from the dispatcher's receiver, the strictness it binds `this` with.
 */
export type CodeStrictness = (code: ts.FunctionLikeDeclaration | ts.SourceFile) => {
  readonly functionCodeStrict?: boolean;
  readonly ambientThisStrict?: boolean;
};

export interface IrFromAstResolver
  extends
    PreparedAsyncFromAstResolver,
    ModuleInitResolver,
    ClassValueResolver,
    LiteralDynamicCodeResolver,
    VectorNumberResolver {
  /** Exact complete-source proof of a local closure's primordial call/apply member. */
  sourceClosureInvocation?(expression: ts.CallExpression): SourceClosureInvocationPlan | undefined;
  /** (#8894) The program's function for the `import()` calls of the source that holds `call`, one of them. */
  importCall?(call: ts.CallExpression): IrFuncRef | undefined;
  /** Exact higher-order parameter certified by the complete source invocation proof. */
  sourceClosureCallableParameter?(node: ts.FunctionTypeNode): boolean;
  /** (#7106 A2c) The runtime-eval function a certified global eval calls; absent: no provider (#7363, Prepared). */
  globalEvalTarget?(call: ts.CallExpression): IrFuncRef | null;
  /** Exact pre-scanned sparse constructor sites. */
  isHoleyArrayConstructor?(expr: ts.NewExpression): boolean;
  /** Exact direct filter consumers of those sparse constructors. */
  isHoleyArrayFilterCall?(expr: ts.CallExpression): boolean;
  /** Exact element writes whose receiver is the same sparse carrier binding. */
  isHoleyArrayElementStore?(expr: ts.ElementAccessExpression): boolean;
  /** Resolve the host-free `%Function.prototype%.[[Call]]` entry point. */
  functionPrototypeCallTarget?(): IrFuncRef | null;
  /**
   * Resolve the fast-standalone predicate for an exact ambient primitive
   * wrapper constructor. Null keeps the operation on direct codegen.
   */
  standaloneWrapperInstanceOfPlan?(ctorName: string): { readonly funcName: string } | null;
  resolveString?(): ValType;
  /**
   * Resolve the backend's canonical boxed-any carrier for a dynamic value.
   * This must match `IrLowerResolver.resolveDynamic()` so a mutable slot and
   * the function parameter that seeds it have the same Wasm representation.
   */
  resolveDynamic?(): ValType;
  /**
   * (#2955 slice 3) Rep predicate: is `IrType.string`'s carrier ValType
   * externref (the host-strings backend), so a string SSA value can flow
   * unchanged into an externref-expected position (host-call args,
   * `__extern_is_undefined` operands)? The two from-ast string-rep arms
   * (`coerceToExpectedExtern` string→externref pass-through,
   * `tryLowerUndefinedCompare` externref-shaped test) previously read
   * `nativeStrings` directly for this — a mode read the #2955 grep gate
   * wants out of the front-end. The mode knowledge now lives on the
   * resolver/lower side (`integration.ts`); from-ast only asks the rep
   * question and demotes (or takes the native fold path) when the answer
   * is no. The answer MUST stay a build-time answer: the native arm of
   * `coerceToExpectedExtern` is a demote throw (claim/demote decisions
   * have no lower-time channel — same constraint as `stringMethodPlan`).
   * Implementation is intentionally
   * `!ctx.nativeStrings` today (byte-inert relocation); a native string
   * (`(ref $AnyString)`) can NEVER satisfy an externref host-arg position,
   * so unlike the number-box capability there is no widening follow-up on
   * the coercion arm — only the undefined-test's fold could ever move to a
   * true abstract op (tracked in #2955's remaining-slices map).
   */
  stringIsExternref?(): boolean;
  /**
   * (#2955 slice 4) Capability predicate: does this compile's lane own the
   * `number_toString` `(f64) -> externref` host import (pre-registered by
   * the legacy source scan whenever a checker-number `.toString()` appears
   * in source)? The from-ast `<number>.toString()` arm previously read
   * `nativeStrings?.() === false` as a PROXY for this — the import is
   * host-lane-only AND its return is host-mode's string carrier
   * (externref), so the mode read was doing capability duty. The answer MUST
   * stay a build-time answer (the
   * native arm is a demote — no lower-time demote channel), the
   * implementation is intentionally `!ctx.nativeStrings` today (byte-inert
   * relocation), and widening (a native number formatter whose return is
   * the `(ref $AnyString)` carrier) is a semantic follow-up tracked in
   * #2955's remaining-slices map, to be validated against the standalone
   * floor.
   */
  hasHostNumberToString?(): boolean;
  /**
   * (#4462) The widening `hasHostNumberToString` deferred: does this lane own a
   * HOST-FREE `Number::toString` whose result is already the IR string carrier?
   * True in the native-string lanes (standalone / WASI / explicit
   * `--nativeStrings`), where #3912 made legacy's own `(n).toString()` native.
   * The provider is resolver-selected (`IR_NUMBER_TO_STRING_NATIVE_FN`), so
   * from-ast never learns which lane it is in. Disjoint from
   * `hasHostNumberToString` by construction — one is `!nativeStrings`, the other
   * `nativeStrings` — so the two arms can never both claim one call.
   */
  nativeNumberToStringAvailable?(): boolean;
  /**
   * (#7066) The selector's `supportsBackendCapability` for this compile: the
   * claim and the lowering read one capability (`number-to-string` for a `+`).
   */
  supportsBackendCapability?(
    capability:
      | "number-to-string"
      | "native-dynamic-to-number"
      | RegExpBuildCapability
      | IrAmbientGlobalFunctionCapability
      | ObjectStaticCapability,
  ): boolean;
  /**
   * (#7253) The host-free provider legacy calls for a direct ambient
   * `parseInt` / `parseFloat` (`(externref, f64) -> f64` / `(externref) -> f64`)
   * or `escape` / `unescape` (`(externref) -> externref`), and (#7267) the
   * native codec's `JSON.parse` entry (`(externref) -> anyref`); null when the
   * lane has none, which keeps the legacy call.
   */
  ambientGlobalFunctionTarget?(name: Exclude<IrAmbientGlobalFunctionName, "isNaN">): IrFuncRef | null;
  /** (#7267) The selector's `jsonParseFoldsAtCompileTime`, asked again per call. */
  jsonParseFoldsAtCompileTime?(call: ts.CallExpression): boolean;
  /**
   * Does this lane own a host-free `Number::toFixed` provider whose result is
   * already the IR string carrier? The bounded literal-digits lowering asks
   * this separately from the host import capability so host behavior remains
   * byte-for-byte unchanged.
   */
  nativeNumberToFixedAvailable?(): boolean;
  /**
   * Does this lane have native console output? Consulted by its capability row
   * (`consoleSurfaceCapability`) on BOTH sides of the claim boundary, so a
   * target without an output provider defers before claiming a call.
   */
  nativeConsoleOutputAvailable?(): boolean;
  /** (#7137) Does this lane recover native i32/u32 class-field domains? */
  nativeNumericDomains?(): boolean;
  /**
   * (#2955 slice 5) Strategy query: how does this mode iterate a
   * `string`-typed for-of iterable? `"char-loop"` = the native fast path
   * (counter loop over `__str_charAt`, slice 6 part 4 — #1183);
   * `"iter-host"` = the host-iterator protocol (`__iterator` import; the
   * host-mode string is already externref-shaped so it feeds the import
   * unchanged). `lowerForOfStatement` previously read `nativeStrings()`
   * directly for this — the LAST functional mode read in from-ast; both
   * loop builders stay here, only the selection is resolver-owned (same
   * shape as `stringMethodPlan`: the selection must be settled at build
   * time since the two strategies build structurally different IR).
   * Resolver-absent default: `iter-host` (preserving the legacy falsy
   * fallthrough). Implementations: integration =
   * `nativeStrings ? "char-loop" : "iter-host"`; the selfhost
   * native-strings build resolver pins `"char-loop"`; linear omits it
   * (iter-host fallthrough, as before).
   */
  stringForOfPlan?(): "char-loop" | "iter-host";
  /**
   * #3787 — mode-selected target and numeric ABI for the exact ambient
   * `String.fromCharCode(...)` static call.
   *
   * The helper is unary in both modes; from-ast preserves the variadic JS
   * surface by invoking it once per argument and concatenating the resulting
   * one-code-unit strings from left to right. Native helpers take i32 after
   * an exact ToUint16 fold; the host import takes f64 and performs ToUint16
   * in JS. `null` keeps resolver-less/unsupported backends on legacy.
   */
  stringFromCharCodePlan?(): {
    readonly funcName: string;
    readonly argumentRep: "i32" | "f64";
  } | null;
  /**
   * #2952 slice 5 — mode-selected callables for dynamic for-in: the key
   * snapshot of a receiver, its length and element, and per-visit liveness.
   * Every plan shares one externref/i32 ABI and preserves the #2964 snapshot
   * ordering. The ordinary pipeline binds runtime symbols; (#7377) the
   * Prepared producer binds the realm's `js.object.*` contracts. (#9343)
   * `object` makes the object to walk of a receiver that may be a string.
   */
  dynamicForInPlan?(receiver: ts.Expression): {
    readonly object?: IrFuncRef;
    readonly keys: IrFuncRef;
    readonly len: IrFuncRef;
    readonly get: IrFuncRef;
    readonly has: IrFuncRef;
  } | null;
  /** (#7609) The source's top-level `this` binding. */
  topLevelThis?: TopLevelThisPlan;
  /**
   * (#7377) The script-var model of a module-init unit (`ScriptVarModel`): which `var` lists declare script vars
   * the unit writes in place. Every resolver that lowers a module-init unit names its pipeline's model; without
   * one the unit refuses by name (`moduleInitScriptVarModel`).
   */
  scriptVarModel?(): ScriptVarModel;
  resolveVec?(valType: ValType): IrVecLowering | null;
  /**
   * #1804 — register-or-recover the vec struct for an element ValType so
   * `lowerArrayLiteral` can type a constructed `vec.new_fixed`'s result SSA
   * value as `{ kind: "ref", typeIdx: vecStructTypeIdx }`.
   */
  resolveVecForElement?(elementValType: ValType): IrVecLowering | null;
  /**
   * Backend value representation for a vec constructed from `elementValType`.
   * WasmGC omits this and keeps the registered `(ref $vec)` default; linear
   * returns `i32`, its canonical arena pointer representation.
   */
  resolveVecValueTypeForElement?(elementValType: ValType): ValType | null;
  /** Backend-specific vec OOB carrier; omission keeps the shared default. */
  resolveVecOutOfBoundsConst?(elementValType: ValType): IrConst | null;
  /** True when the TS expression is a vec carried by a scalar backend value. */
  isVecValueExpression?(expr: ts.Expression): boolean;
  /**
   * Slice 10 (#1169i) — return metadata for the named extern class, or
   * `undefined` if no such class is registered.
   */
  getExternClassInfo?(className: string): IrExternClassMeta | undefined;
  /**
   * #1375 narrow slice — TS-narrowing fast-path for optional chaining.
   * Returns `true` when the TypeScript type of `expr` is provably non-null
   * (i.e. `getNonNullableType(t) === t`). Used by `lowerPropertyAccess`
   * to skip the `?.`-on-nullable-receiver throw when TS has already
   * narrowed away null/undefined — the IR's `isIrTypeNullable` is more
   * conservative (treats `extern` as always nullable), so this gate
   * recovers a small set of well-typed `m?.x` cases where `m: Map<...>`
   * (no `| undefined`) is genuinely non-null at TS level.
   *
   * When unimplemented or returns `undefined`, `lowerPropertyAccess`
   * keeps the existing throw → legacy fallback.
   */
  isExpressionTsNonNullable?(expr: ts.Expression): boolean | undefined;
  /**
   * (#2856) Host-extern support — resolve a bare identifier to an ambient
   * host global registered by the legacy `collectDeclaredGlobals` pass
   * (`document` → `{ importName: "global_document", className: "Document" }`).
   * Returns `undefined` for anything that isn't a registered declared global.
   * In host-free modes (standalone/wasi/strictNoHostImports) the legacy pass
   * registers nothing, so this resolves nothing — the capability gate
   * (`hostExternCapability`) already made the selector defer those functions.
   */
  getHostGlobalInfo?(name: string): { importName: string; className: string } | undefined;
  /**
   * #4576 — exact source-node authorization for the standalone dom@1
   * provider. Absence never falls back to a name/type guess.
   */
  standaloneDomOperation?(node: ts.Node): IrStandaloneDomOperation | undefined;
  /** (#7274) The plan-certified native ArrayBuffer operation `node` is; absent where the surface does not claim. */
  nativeBufferOperation?(node: ts.Node): IrNativeBufferOperation | undefined;
  /**
   * (#4461) The host-free `Map` carrier. Returns the lane's native `$Map`
   * module-binding storage type (`(ref null $Map)` as an IR `val`) when this
   * compile lowers `Map` to the WasmGC struct (#1103a), and `undefined` on the
   * JS-host lane, where `Map` is an externref extern class instead.
   *
   * This is the SINGLE predicate that decides the native-map lowering arms, so
   * it is also what the selector's `allowNativeMapStorage` option must agree
   * with — one fact, two readers, no independent mode reads.
   *
   * PURE — it never materializes anything. It answers `undefined` until the
   * `$Map` struct actually exists in this module, which is what makes it safe
   * to call from a hot path. Use {@link ensureNativeMapStorageType} at the one
   * site that is genuinely constructing a Map; see that method for why.
   */
  nativeMapStorageType?(): IrType | undefined;
  /**
   * The MATERIALIZING twin of {@link nativeMapStorageType}: registers the
   * `$Map` struct + its runtime helpers if absent, then reports the storage
   * type.
   *
   * The split is load-bearing, not stylistic. #4461 shipped ONE method that
   * always materialized, and both from-ast call sites asked it BEFORE they knew
   * they were looking at a Map — `lowerNewExpression` asked on every `new`, and
   * the module-binding probe on every method receiver. In a native-string or
   * standalone lane that emitted the entire twelve-function `$Map` runtime
   * (`__map_new`, `__map_get`, `__map_set`, `__map_has`, `__map_delete`,
   * `__map_clear`, `__map_size`, the two iterator helpers, `__map_lookup_idx`,
   * `__hash_anyref`, `__same_value_zero`) plus its struct types into every
   * module containing a `new` expression. Measured on a two-class module with
   * no `Map` anywhere: +1,374 bytes, 59 → 71 functions. That is what changed
   * the wasm hash of 508 test262 files, regressed 297 in
   * `language/expressions/class/elements`, and failed the standalone
   * high-water floor.
   *
   * So: a QUERY must not emit. Only call this once the construct is PROVEN to
   * be a `Map`.
   */
  ensureNativeMapStorageType?(): IrType | undefined;
  /** Shared binding inference, settled before the initializer is lowered. */
  localNeedsDynamicCarrier?(declaration: LocalDeclaration): boolean;
  /** (#9382) A later store may be of another type than `first`, the type of the lowered initializer. */
  localStoresOther?(declaration: LocalDeclaration, first: "number" | "boolean"): boolean;
  /**
   * The backend's plan for a `String.prototype` call (`string-method-surface.ts`),
   * the helper picked for the receiver's proven encoding. `null`: the backend
   * has no plan, which selection has already refused.
   */
  stringMethodPlan?(method: string, argCount: number, receiverEncoding: Encoding | undefined): StringMethodPlan | null;
  /** Exact #3521 global underscore replacement inside the linked parser. */
  fnctorNativeStringReplace?(call: ts.CallExpression): boolean;
  /** Non-escaping substring locals are cheaper through legacy's scalar descriptor read. */
  preferLegacyFlatSubstringCharCodeAt?(receiver: ts.Expression): boolean;
  /**
   * (#3931) Backend half of the #2682 canonical char-read-loop hoist. Asked
   * ONCE per recognised loop (`ir/strings/char-read-loop.ts` has already discharged
   * the `0 <= i < recv.length` proof); `null` refuses the optimisation and the
   * loop lowers exactly as before.
   *
   * `hoist` is the native-strings answer: `flattenFuncName` is called ONCE in
   * the loop preheader and its result parked in a string-carrier slot, after
   * which each body read is `readFuncName(flat, i)` — no per-iteration
   * flatten, no bounds/NaN branch. `trustedFuncName` is the host answer: host
   * strings have no flattenable descriptor, so there the win is purely
   * dropping the guard around the `wasm:js-string` builtin.
   *
   * Both names take/produce only STRING-carrier and i32 values — deliberately,
   * so no IR value here is typed with a raw backend `ref` (a prepared
   * component carrying one is refused, which would demote the whole function
   * and silently undo the optimisation).
   *
   * Mode-free by construction on the from-ast side (the #2955 discipline): all
   * the helper names come from here, so a backend with neither answer (linear,
   * Porffor) simply omits the callback.
   */
  charReadPlan?(): {
    hoist: { flattenFuncName: string; readFuncName: string } | null;
    trustedFuncName: string | null;
  } | null;
  /**
   * (#2856) Resolve an extern-class member through the legacy inheritance
   * chain (`ctx.externClasses` + `ctx.externClassParent` — e.g. `appendChild`
   * on an `Element` receiver resolves on `Node`). `node`, when provided, is
   * the use-site AST node (the PropertyAccessExpression or its enclosing
   * CallExpression) — the resolver uses the checker's type AT THE USE SITE to
   * brand an externref-typed result with its extern class name
   * (`resultClassName`), which is what lets chained member access
   * (`document.body.appendChild(...)`, `e.style.cssText = ...`) dispatch.
   * Registration-time result types can't provide this (overloads collapse to
   * the first signature; generic returns have no symbol).
   */
  resolveExternMember?(
    className: string,
    memberName: string,
    kind: "method" | "property",
    node?: ts.Node,
  ):
    | {
        /** The registered import prefix — `${prefix}_${method}` / `${prefix}_get_${prop}`. */
        importPrefix: string;
        /** Method signature (params[0] = receiver externref), when kind = "method". */
        method?: { params: ValType[]; results: ValType[]; requiredParams: number };
        /** Property info, when kind = "property". */
        property?: { type: ValType; readonly: boolean };
        /** Extern class name of the RESULT when it is an externref-shaped host
         *  object (checker-derived at the use site); undefined otherwise. */
        resultClassName?: string;
      }
    | undefined;
  /**
   * (#2856 C2) True when `expr`'s checker type names a TypedArray-family
   * view (Uint8Array, Int16Array, Uint8ClampedArray, …, or a subarray
   * view). Element WRITES on those carry per-view conversion semantics
   * (ToUint8 / ToUint8Clamp / packed-storage truncation — see the legacy
   * `compileElementAssignment` view arms) that the plain vec store helper
   * must not bypass, so `lowerElementStore` demotes them to legacy.
   * Element READS are unaffected (value-identical to plain vec reads).
   */
  isTypedArrayViewExpr?(expr: ts.Expression): boolean;
  /**
   * (#2856 Capability C) Resolve the checker-owned module declaration for
   * this identifier to the exact legacy storage slot. Passing `writeValue`
   * additionally proves that the declaration is mutable and that the RHS
   * preserves its storage representation. Locals/params/imports/unsupported
   * module declarations return undefined.
   */
  resolveModuleBinding?(node: ts.Identifier, writeValue?: ts.Expression): ModuleBindingGlobal | undefined;
  /** (#8093) `ns.x` of a namespace import `ns`: the home of the export `x` names (§10.4.6.8 [[Get]]). */
  resolveNamespaceExport?(access: ts.PropertyAccessExpression): ModuleBindingGlobal | undefined;
  ownsScriptVarProperty?(node: ts.VariableDeclaration | ts.FunctionDeclaration): boolean;
  ownsEvalVar?(node: ts.Node): boolean;
  readsEvalGlobalProperty?(node: ts.Identifier): boolean;
  readsScriptVarProperty?(node: ts.Identifier): boolean;
  /** (#7372 slice 3) The script property `node` reads exists only after a sloppy write: absent, a read throws. */
  scriptPropertyMayBeAbsent?(node: ts.Identifier): boolean;
  /** (#7372 2a) What the evaluation of a block function of global code writes (`annexb-block-function-values.ts`). */
  scriptBlockFunctionVar?(declaration: ts.FunctionDeclaration): annexB.ScriptVarTarget | undefined;
  /** The global that holds the value of a tagged template or a class (`site-homes.ts`). */
  siteHome?(site: ts.TaggedTemplateExpression | ts.ClassDeclaration): IrGlobalRef | undefined;
  /**
   * #3791, #7106 lever R — the host-free `.test` / `.exec` bridge, over the
   * in-module carrier helpers' canonical receiver-first externref ABI.
   * `isNativeRegExpReceiver` is the side-effect-free question: a
   * `native-regexp` lane and a RegExp receiver. `nativeRegExpMethodPlan`,
   * asked only after it, registers the method's helper and names a stable
   * top-level carrier's real legacy module global as the receiver (absent:
   * the receiver is lowered as an IR value).
   */
  isNativeRegExpReceiver?(receiver: ts.Expression): boolean;
  /** (#7364) The selector's `nativeRegExpCompiles`, asked again where a static construction is built. */
  nativeRegExpCompiles?(pattern: string, flags: string): boolean;
  /** (#7525) The selector's `isBigIntOperand`, asked again where a dynamic numeric operator is built. */
  isBigIntOperand?(expr: ts.Expression): boolean;
  nativeRegExpMethodPlan?(
    receiver: ts.Expression,
    method: RegExpCarrierMethod,
  ): { readonly receiverGlobal?: IrGlobalRef };
  /**
   * #3793 — existing retained function-object module carrier plus its live
   * receiver-preserving closed method dispatcher.
   */
  retainedFunctionMethodPlan?(
    call: ts.CallExpression,
  ): { readonly receiverGlobal: IrGlobalRef; readonly funcName: string } | null;
  /** #4387 — stable fnctor instance inheriting one intrinsic Array prototype. */
  fnctorArrayMethodPlan?(
    call: ts.CallExpression,
  ): { readonly receiverGlobal: IrGlobalRef; readonly funcName: string } | null;
  /** #3791 exact stable module numeric vec at a direct-call boundary. */
  staticNumericArrayRead?(
    expression: ts.Expression,
    expected: IrType,
  ): { readonly globalRef: IrGlobalRef; readonly type: IrType } | null;
  /** (#7233) Legacy module-global storage of a static private field (`staticPrivateFieldOwner`). */
  classStaticFieldStorage?(
    owner: ts.ClassDeclaration,
    field: ts.PrivateIdentifier,
  ): { readonly globalRef: IrGlobalRef; readonly type: IrType } | undefined;
  /** True for any checker-owned top-level lexical, including unsupported reps. */
  isDirectModuleBinding?(node: ts.Identifier): boolean;
  /** True when the identifier resolves to an ambient declaration-file symbol. */
  isAmbientBinding?(node: ts.Identifier): boolean;
  /** (#7118) Every declaration of the identifier's symbol is a lib one. */
  isLibOnlyBinding?(node: ts.Identifier): boolean;
  withFallbackIsGlobalProperty?(id: ts.Identifier, outer: ts.WithStatement): boolean;
  unboundGlobalName?(node: ts.Identifier): UnboundGlobalName | undefined; // (#7354 Ty, #8004) a name nothing binds
  /** (#7127) The module's builtin-prototype brand companion is seeded. */
  builtinProtoCompanionSeeded?(): boolean;
  /** (#7106 lever O) The program has a runtime-eval site that may run. */
  runtimeEvalMayExecute?(): boolean;
  /** (#7294) `<builtin>.prototype.<member>`'s kind when its support function answers it on this lane. */
  builtinProtoMember?(builtin: string, member: string, anchor: ts.Node): "method" | "getter" | undefined;
  /** Exact source-bound Number call; no physical conversion provider is implied. */
  preparedNumberCall?(call: ts.CallExpression): boolean;
  /** (#7354 T) Exact source-bound `isNaN` call: `Number(v)`'s conversion, then the NaN test. */
  preparedIsNaNCall?(call: ts.CallExpression): boolean;
  preparedIsFiniteCall?(call: ts.CallExpression): boolean;
  /** (#7350 B3a) Exact source-bound `Boolean` call: ToBoolean of the first argument. */
  preparedBooleanCall?(call: ts.CallExpression): boolean;
  /** (#7697, #8400) Exact source-bound `parseInt` / `parseFloat` / `escape` / `unescape` call: ToString, then it. */
  preparedStringFunctionCall?(call: ts.CallExpression): RealmStringFunctionName | undefined;
  /** Exact current ambient Object.create(null) source call; symbolic provider only. */
  preparedObjectCreateCall?(call: ts.CallExpression): "null" | undefined;
  /** Source-owned ordinary descriptor read; actual allocation provenance is revalidated downstream. */
  preparedOrdinaryPropertyRead?(
    expression: ts.PropertyAccessExpression,
  ): { readonly key: string; readonly resultType: IrType } | undefined;
  /** (#7354 O1, #7579) The literal is the realm's on the Prepared path: an ordinary object, or an array. */
  preparedRealmLiteral?(literal: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression): boolean;
  /** (#8382) The array surely has the element when `access` is evaluated. */
  elementExists?(access: ts.ElementAccessExpression): boolean;
  readonly numberVectors?: VectorMethodResolver["numberVectors"] & NumberBufferResolver["numberVectors"];
  /**
   * #3787 checker identity for the global String constructor. JavaScript
   * inputs compiled without lib declarations may leave the identifier
   * unresolved; the production resolver treats that as the global only when
   * no source declaration owns the name.
   */
  isAmbientStringBinding?(node: ts.Identifier): boolean;
  /**
   * True only when `IrType.dynamic` lowers to the raw externref carrier.
   * This permits exact externref runtime boundaries (currently parseInt /
   * parseFloat) to consume a dynamic string result without an invented
   * unbox. Fast AnyValue carriers return false.
   */
  dynamicCarrierIsExternref?(): boolean;
  /**
   * (#7354 Fa) The all-dynamic signature the Prepared native lane gives an unannotated closure literal, if any
   * (`source-dynamic-contracts.ts`). A lane without it keeps the annotated-closure rule.
   */
  dynamicClosureSignature?(expression: ts.FunctionLikeDeclaration): IrClosureSignature | undefined;
  /** (#9173) What every function that `call` can reach gets and gives, where the compiler knows them all. */
  knownCallSignature?(call: ts.CallExpression): IrClosureSignature | undefined;
  /** (#9173) Every call of the function is such a call, so no other one has to find it. */
  isOnlyCalledDirectly?(expression: ts.Node): boolean;
  /** (#7354 Fa) The script `var` holds its function-expression initializer from its declaration on. */
  staticFunctionValue?(declaration: ts.VariableDeclaration): boolean;
  createsFunctionObjects?(): boolean; // (#7354 F1b) closures are function values with properties
  createsFunctionValues?(): boolean; // (#8004) a call through a value has a dispatcher (`ProgramObjects.functions`)
  changesPrototypes?(): boolean; // (#9189) a [[Prototype]] may change (`ProgramObjects.setsPrototypeOf`)
  iteratesByProtocol?(): boolean; // (#8109) a dynamic for-of and array pattern run `dynamic-iteration.ts`'s steps
  /** (#7773, #7713) The primordial `Symbol` the program cannot replace (`source-program-facts.ts`). */
  isolatedSymbolBinding?(identifier: ts.Identifier): boolean;
  readonly sealedSites?: SealedSites; // (#8948) `classes/sealed-instances.ts`, where the program has sealed constructors
  readonly sealedBodiesOf?: SealedProgram["bodiesOf"];
  readonly temporaryConstructions?: ReadonlySet<ts.Node>; // (#9568) `SealedFacts` in `classes/sealed-facts.ts`
  heldRealmObject?(name: string): string | undefined; // (#7709) the held realm plain object `name` reads, by id
  holdsBigInts?(): boolean; // (#8349) the program holds the realm's BigInt family
  readonly mayBeBigInt?: MayBeBigInt; // (#8378) where it does: whether an operand may be a BigInt
  readonly mayAnswerBigInt?: (left: ts.Expression, right: ts.Expression) => boolean; // and a numeric operator's answer
  isPristineBuiltinGlobal?(identifier: ts.Identifier): boolean; // (#7354 O1) `builtin-global-binding.ts`
  unchangedGlobalMember?(expr: ts.Expression): string | undefined; // (#8754) `builtin-global-binding.ts`, by catalog id
  foldsBuiltinMember?(identifier: ts.Identifier): boolean; // (#7350) `builtin-global-binding.ts`, `X.k` folds
  /** (#7354 C2) A function expression's code strictness, and the strictness it binds its own `this` with, if any. */
  readonly closureCodeStrictness?: CodeStrictness;
  /** (#7354 C2) Some closure binds its own `this`: every call of a closure value is the dispatcher's. */
  closuresBindReceivers?(): boolean;
  /** A Prepared function expression reads the actual count (and extras) installed by its caller. */
  closuresReadArgumentsEntry?(): boolean;
  /**
   * (#7354 O7) A named member of a dynamic value takes a compound write (`o.x += v`, `o.x++`): one `dyn.member_get`,
   * one `dyn.member_set`, legalized by the realm. The ordinary pipeline keeps its refusal.
   */
  dynamicCompoundMemberWrites?(): boolean;
  /** (#7354 U) The function's body is the run-time abort (`abort-bodies.ts`); its statements are not lowered. */
  abortedBody?(fn: ts.FunctionLikeDeclaration): boolean;
  /** (#9021) What the refused statement, function body or function throws (`unsupported-throws.ts`). */
  refusedCode?(node: ts.Node): string | undefined;
  /**
   * (#7106 Stage 4) True when this lane lowers `recv.<method>(…arity args)` on
   * a dynamic receiver through the `__ir_dyn_mcall_<m>_<n>` brand-dispatch
   * wrapper (host-free, non-fast lanes).
   */
  dynamicMethodCallWrapper?(method: string, arity: number): boolean;
  /**
   * (#7106 compareArray.format) True when this lane lowers
   * `Array.prototype.<method>.call(recv, …)` through the
   * `__ir_arr_borrow_<m>_<n>` wrapper built from legacy's borrow compiler.
   */
  arrayPrototypeBorrowWrapper?(method: string): boolean;
  /** (#7106 module-init lever A) The constant a `Number.<CONST>` / `Math.<CONST>` read folds to, else undefined. */
  ambientNamespaceConstant?(expr: ts.PropertyAccessExpression): number | undefined;
  /**
   * (#7106 propertyHelper) The runtime wrapper a dynamic `delete` at `site`
   * calls (strict / sloppy, decided like legacy's `compileDeleteExpression`;
   * (#7471) on the Prepared path by its code strictness), or undefined where
   * the dynamic carrier is not an externref.
   */
  dynamicDeleteSymbol?(site: ts.DeleteExpression): string | undefined;
  /** (#9190) The texts that the source spells for a computed key. Only a build with `guardKeys` answers. */
  spelledKeys?(key: ts.Expression): readonly string[];
  /**
   * (#7471) The delete boxes a raw externref receiver (a Prepared function-local object) onto the carrier, as a read
   * and a write do. Only the Prepared native lane answers, so the ordinary pipeline's delete keeps the dynamic
   * receivers its selector admits (PRV-7471 B3).
   */
  dynamicDeleteBoxesExternref?(): boolean;
  /**
   * (#7106) Does legacy route this `<value> instanceof <parameter>` through its
   * generic runtime operator? The same question the selector asked.
   */
  dynamicInstanceOfAtLegacyParity?(site: ts.BinaryExpression): boolean;
}
