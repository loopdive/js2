// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * Where the Prepared source producer admits TypeScript's `any` as the logical
 * dynamic value, and with which carrier.
 *
 * - Host async frames keep a JS value across `await` (identity transport,
 *   physically the host's `externref`).
 * - (#7354 D1) Internal synchronous functions on standalone WasmGC take and
 *   return an explicitly annotated `any`: the dynamic-value legalization lowers
 *   it to the native `externref` carrier. An exported `any` is a host boundary
 *   and keeps its existing contract (the Boolean `any` result, or a refusal).
 * - (#7354 P) On that lane a parameter without a TypeScript annotation is the
 *   dynamic value too. Nothing checks an untyped or JSDoc-typed parameter at
 *   runtime, and its callers include top-level code, calls with missing
 *   arguments and calls through values, so no call-site type is a contract.
 *   An unannotated result is dynamic where the checker cannot vouch for the
 *   value the body returns: it is `any`, or the body can also run off its end
 *   (that path returns `undefined`). Other unannotated results keep the
 *   producer's inference, which the middle end checks against the lowered
 *   body. Either contract triggers the legalization below like an explicit
 *   `any`.
 * - (#7354 H) On that lane a script `var` without a proven typed home lives in
 *   the carrier whatever the checker infers for it, so "the checker cannot
 *   vouch" also covers every value read from such a home and passed on
 *   unchanged (`source-dynamic-provenance.ts`). The producer asks all of these
 *   through one {@link ProgramDynamicContracts} per program, so the home, the
 *   result contracts and the flow rule answer from the same provenance.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import type { ModuleExports } from "../modules/module-export-resolution.js";
import { primitiveRealmMethodCall } from "../functions/function-object-lowering.js";
import { ts } from "../../ts-api.js";
import { NATIVE_WRAPPER_CONSTRUCTORS } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrClosureSignature, IrType } from "../core/types.js";
import type { IrFunction } from "../core/nodes.js";
import { irIntrinsicFuncRef, irUnitFuncRef } from "../core/callable-bindings.js";
import { buildSharedPropertyReadBase } from "../objects/property-read-base-helper.js";
import { IrUnsupportedError } from "../outcomes.js";
import { ownRefusal } from "../control-flow/abort-bodies.js";
import { unframedGeneratorBody } from "../async/async-linear-prepare.js";
import type { IrUnitId } from "../identity.js";
import {
  DynamicValueGap,
  legalizeDynamicValues,
  refuseUnadmittedThrows,
} from "../program/dynamic-value-legalization.js";
import { legalizeDynamicAllocations } from "../program/dynamic-carrier-types.js";
import { retargetNumberToString } from "../program/number-to-string-target.js";
import { programObjects } from "../objects/source-plain-objects.js";
import { readsCatchPayload } from "../bindings/catch-payload.js";
import { isClassDefinition } from "../../shared/class-syntax.js";
import { isNewTargetObserver } from "../../shared/new-target-reads.js";
import { realmObjectOf } from "../program/builtin-prototype-keys.js";
import { realmBuiltinOperand, type RealmGlobals } from "../realm/realm-static-call.js";
import { isAssignmentPatternPart } from "../bindings/destructuring-pattern-shape.js";
import {
  unboundProgramGlobal,
  type UnboundGlobalName,
  foldsBuiltinMember,
  GLOBAL_ALIASES,
  pristineBuiltinGlobal,
  mayWriteGlobalKey,
  readsGlobalThisObject,
  scriptVarOfRealmGlobal,
  unchangedGlobalMember,
} from "../realm/builtin-global-binding.js";
import {
  callsBuiltinsThroughValues,
  iteratesByProtocol,
  type LegalizationProgram,
} from "../program/dynamic-value-kinds.js";
import type { IrFunctionIdentity, IrSourceId } from "../../shared/contracts/ir-identity.js";
import { numberFormatRadixSupportDeclarations } from "../program/formatter-support.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";
import type { ValType } from "../../wasm/model/instructions.js";
import { functionBodyAlwaysTerminates, irFunctionBodyReturnsValue } from "../functions/function-body-shape.js";
import { someReturnedValue } from "../functions/function-returns.js";
import {
  sourceDynamicProvenance,
  sourceFunctionCallee,
  type SourceDynamicProvenance,
} from "./source-dynamic-provenance.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";
import { isObjectLiteralMethod, ownedByDescriptorLiteral } from "../objects/ordinary-object-closure-signatures.js";
import { isTopLevelStatementDeclaration, type RepeatedGlobals } from "../../shared/var-declaration-lists.js";
import { isNonReferenceName, storesRightOperand, stripParens } from "../../shared/binding-writes.js";
import { irDynamicDeleteHelperName } from "../../shared/contracts/dynamic-delete-helper.js";
import { excludedGlobalKey, scriptVarProperties } from "../realm/script-var-properties.js";
import { valuelessGlobalVars } from "../realm/valueless-global-vars.js";
import { preparedBindingRewritten } from "../modules/module-binding-script-var.js";
import { isClassMemberDeclaration, isMemberClosure } from "../classes/class-values.js";
import {
  declarationsReadAsValues,
  exportLeavesProgram,
  exportsAsValue,
  functionName,
  isFunctionLocalDeclaration,
  type ValueDeclaration,
} from "../functions/function-declaration-values.js";
import { primitiveSignature } from "../../frontend/function-export-signature.js";
import type { AnnexBBlockFunction } from "../../shared/annexb-block-functions.js";
import { scriptBlockFunctions } from "../functions/annexb-block-function-values.js";
import { materializesStableArguments, readsOwnArgumentsEntry } from "../analysis/ast-scope.js";
import { endsExpectedArguments } from "../functions/parameter-entry-bindings.js";
import type { CodeStrictness } from "../from-ast.js";
import {
  literalDynamicCodeCallees,
  literalEvalSites,
  NO_LITERAL_DYNAMIC_CODE,
  type LiteralDynamicCodeSites,
} from "../eval/literal-dynamic-code.js";
import {
  forEachOwnScopeUse,
  isReceiverBindingFunction,
  ownThisEscapes,
  receiverValueEscapes,
  scriptThisEscapes,
  readsAmbientThisGlobal,
} from "../../shared/body-references-own-this.js";
import { sourceRunsDynamicCode } from "../../shared/intrinsic-prototype-writes.js";
import { makeIrAmbientBindingPredicate } from "../modules/module-bindings.js";
import {
  planSourceGoal,
  planTopLevelThis,
  type SourceGoalPlan,
  type TopLevelThisPlan,
} from "../functions/this-binding.js";

type Carries = SourceDynamicProvenance["carries"];
type Signature = { readonly params: readonly IrType[]; readonly returnType: IrType | null };
/** A program global as the source producer holds it: only its storage type matters here. */
type SourcePolicy = Pick<RuntimeManifestPolicy, "backend" | "target" | "stringConst">;
/** The policy a declaration's lane is decided under: with whether the host calls a declaration (its export leaves). */
type LanePolicy = SourcePolicy & { readonly hostCalled: (declaration: ts.FunctionDeclaration) => boolean };
const DYNAMIC: IrType = Object.freeze({ kind: "dynamic" });
const IR_BOOLEAN_RESULT: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "i32", boolean: true }) });
/**
 * (#7377) The realm's for-in contracts: the key snapshot (EnumerateObjectProperties), its list, and HasProperty for
 * per-visit liveness.
 */
const FOR_IN_PLAN = Object.freeze({
  keys: irIntrinsicFuncRef("js.object.for-in-keys"),
  len: irIntrinsicFuncRef("js.object.key-list-length"),
  get: irIntrinsicFuncRef("js.object.key-list-get"),
  has: irIntrinsicFuncRef("js.object.has"),
});

/** Canonical any identity excludes TypeScript's separate error-any recovery type. */
export function checkerAny(checker: ts.TypeChecker, node: ts.Node): IrType | undefined {
  return checker.getTypeAtLocation(node) === checker.getAnyType() ? { kind: "dynamic" } : undefined;
}

/** The scalar a number, boolean or string checker type lowers to. */
export function checkerScalar(checker: ts.TypeChecker, node: ts.Node): IrType | undefined {
  const type = checker.getTypeAtLocation(node);
  if ((type.flags & ts.TypeFlags.NumberLike) !== 0) return { kind: "val", val: { kind: "f64" } };
  if ((type.flags & ts.TypeFlags.BooleanLike) !== 0) return { kind: "val", val: { kind: "i32", boolean: true } };
  if ((type.flags & ts.TypeFlags.StringLike) !== 0) return { kind: "string" };
  return undefined;
}

function annotatedAny(checker: ts.TypeChecker, annotation: ts.TypeNode | undefined): boolean {
  return annotation !== undefined && checker.getTypeFromTypeNode(annotation) === checker.getAnyType();
}

/** (#8668) Whether `type` is a union no scalar holds (`number | "a"`, `4 | undefined`). */
const mixesKinds = (type: ts.Type): boolean =>
  type.isUnion() &&
  ![ts.TypeFlags.NumberLike, ts.TypeFlags.BooleanLike, ts.TypeFlags.StringLike].some((kind) =>
    type.types.every((part) => (part.flags & kind) !== 0),
  );

/**
 * A value an unannotated body returns that the checker's `result` cannot vouch for: the checker says `any`,
 * (#8668) values of several kinds, or `never` of a function that only returns its own calls (`function f(n) { if (n > 2)
 * throw n; return f(n + 1); }`), the body can also run off its end, which returns `undefined`, or (#7354 H) a returned
 * value may be the dynamic value whatever the checker infers for it. (#7667) A JSDoc `@returns` is not parsed on this
 * lane, so the result is typed from the body.
 */
function uncheckedResult(checker: ts.TypeChecker, body: ts.Block, result: ts.Type, carries: Carries): boolean {
  return (
    irFunctionBodyReturnsValue(body) &&
    (result === checker.getAnyType() ||
      result === checker.getNeverType() ||
      mixesKinds(result) ||
      !functionBodyAlwaysTerminates(body) ||
      someReturnedValue(body, carries))
  );
}

/** (#8129) Whether `type` may be a string or a String object: string-like, the String interface, or a union with one. */
const mayBeString = (type: ts.Type): boolean =>
  (type.flags & ts.TypeFlags.StringLike) !== 0 ||
  type.getSymbol()?.getName() === "String" ||
  (type.isUnion() && type.types.some(mayBeString));

/** (#8129) Whether `checker` types an expression as a string ({@link mayBeString}): `programObjects`' `stringTyped`. */
export const stringTypedOf =
  (checker: ts.TypeChecker) =>
  (node: ts.Expression): boolean =>
    mayBeString(checker.getTypeAtLocation(node));

/**
 * (#8588) Whether `checker` resolves the member `name` names to a property only the program declares, none of the
 * lib's: `programObjects`' `declaresMember`. An untyped receiver resolves no property, a string or a union with one
 * resolves the lib's String member.
 */
export const declaresMemberOf =
  (checker: ts.TypeChecker) =>
  (name: ts.Node): boolean => {
    const declarations = checker.getSymbolAtLocation(name)?.declarations ?? [];
    return declarations.length > 0 && declarations.every((declaration) => !declaration.getSourceFile().hasNoDefaultLib);
  };

/**
 * Whether `declaration`'s contracts are on the native lane, which is for synchronous functions no host calls: an
 * `export` modifier (also `export default`) leaves it here, unless (#7833) the export is the declaration's function
 * value or (#8050) the export does not leave the program. A function exported by name (`export { f }`) keeps the
 * native contract, and the presentation's export join refuses it unless its export is its value, since its slots are
 * not the host's.
 */
function nativeContractLane(policy: LanePolicy, declaration: ts.FunctionDeclaration | undefined): boolean {
  if (policy.backend !== "wasmgc" || hasModifier(declaration, ts.SyntaxKind.AsyncKeyword)) return false;
  const hostCalled = declaration !== undefined && policy.hostCalled(declaration);
  return policy.target === "standalone" && !hostCalled;
}

function hasModifier(
  node: { readonly modifiers?: ts.NodeArray<ts.ModifierLike> } | undefined,
  kind: ts.SyntaxKind,
): boolean {
  return node?.modifiers?.some((modifier) => modifier.kind === kind) ?? false;
}

/**
 * The dynamic contract of a parameter, if its lane admits one: an annotated `any`, or an unannotated parameter.
 * (#7354 W2) Only a syntactic annotation types a parameter natively (`syntacticAnnotation`); a JSDoc `@param` is a
 * comment (#7667). Provenance asks it of a parameter read.
 */
function sourceDynamicParameter(
  checker: ts.TypeChecker,
  policy: LanePolicy,
  declaration: ts.FunctionDeclaration,
  parameter: ts.ParameterDeclaration,
): IrType | undefined {
  if (!nativeContractLane(policy, declaration)) return undefined;
  const annotation = syntacticAnnotation(parameter);
  if (annotation === undefined) return { kind: "dynamic" };
  return annotatedAny(checker, annotation) ? checkerAny(checker, parameter.name) : undefined;
}

/** The dynamic result contract on the native lane: an annotated `any`, or an unannotated result the checker cannot vouch for. */
function sourceDynamicResult(
  checker: ts.TypeChecker,
  policy: LanePolicy,
  declaration: ts.FunctionDeclaration,
  carries: Carries,
): IrType | undefined {
  if (!nativeContractLane(policy, declaration)) return undefined;
  const signature = checker.getSignatureFromDeclaration(declaration);
  if (!signature) return undefined;
  const result = checker.getReturnTypeOfSignature(signature);
  // The producer refuses a declaration without a body before it asks for a contract.
  const annotation = syntacticAnnotation(declaration);
  const dynamic = annotation
    ? annotatedAny(checker, annotation) && result === checker.getAnyType()
    : uncheckedResult(checker, declaration.body!, result, carries);
  return dynamic ? { kind: "dynamic" } : undefined;
}

/**
 * (#7354 T/X review) Natively an unannotated result the checker types Boolean, and that is not dynamic, is the
 * Boolean carrier: the propagated result (shared with the ordinary pipeline) lowers it to a plain `i32`, which the
 * presentation's source-declaration join refuses (`return e === 3`, `return 1 === 1` in a parameterless function).
 */
function sourceBooleanResult(
  checker: ts.TypeChecker,
  policy: LanePolicy,
  declaration: ts.FunctionDeclaration,
): IrType | undefined {
  const signature = checker.getSignatureFromDeclaration(declaration);
  return nativeContractLane(policy, declaration) &&
    declaration.type === undefined &&
    signature !== undefined &&
    (checker.getReturnTypeOfSignature(signature).flags & ts.TypeFlags.BooleanLike) !== 0
    ? IR_BOOLEAN_RESULT
    : undefined;
}

/** Whether `expression` has the all-dynamic signature ({@link sourceDynamicClosureSignature}), which it may refuse. */
function allDynamicClosure(policy: LanePolicy, expression: ts.FunctionLikeDeclaration): boolean {
  const objectMember = isObjectLiteralMethod(expression) || ts.isAccessor(expression);
  const objectClosure = objectMember || ownedByDescriptorLiteral(expression);
  return (
    nativeDynamicLane(policy) &&
    (ts.isFunctionExpression(expression) ||
      ts.isFunctionDeclaration(expression) ||
      ts.isArrowFunction(expression) ||
      objectMember) &&
    !(objectClosure && !nativeContractLane(policy, ts.findAncestor(expression.parent, ts.isFunctionDeclaration))) &&
    expression.type === undefined &&
    (expression.asteriskToken === undefined ||
      ((!ts.isFunctionDeclaration(expression) || isFunctionLocalDeclaration(expression)) &&
        !hasModifier(expression, ts.SyntaxKind.AsyncKeyword))) &&
    expression.parameters.every((parameter) => parameter.type === undefined && parameter.questionToken === undefined)
  );
}

/**
 * (#7354 Fa) A function expression or arrow whose parameters and result carry no TypeScript annotation is a function value
 * with P's all-dynamic signature on the native lane: every parameter and the result are the dynamic value. Its
 * callers include calls through values (`js.closure.call:N` passes and returns the carrier), so, as for an
 * unannotated declaration's parameters, no call site types it. (#7926) A parameter's default is evaluated in the body's
 * entry when its argument is undefined; the first one is the function's `length` (`defaultParamStart`). (#8383) A rest
 * parameter has a slot of its own and ends `length` too (`takeEntry`). An async generator and a top-level generator
 * declaration, a unit of its own, have no such contract; (#8123) a sync generator expression, (#8124) a generator
 * method, (#8491) a nested generator declaration and (#8333) an async function have it (`generator-closures.ts`).
 * (#7354 O2) Object methods and accessors use the realm's receiver-aware dispatcher. They and function expressions in
 * descriptor literals follow the lane of their enclosing declaration. In an exported function they keep the checker's
 * signature ({@link ownedByDescriptorLiteral}).
 */
function sourceDynamicClosureSignature(
  policy: LanePolicy,
  expression: ts.FunctionLikeDeclaration,
): IrClosureSignature | undefined {
  if (!allDynamicClosure(policy, expression)) return undefined;
  if (isObjectLiteralMethod(expression) && referencesOwnSuper(expression))
    throw new IrUnsupportedError("body-shape-rejected", "build", "object literal super needs a home-object plan");
  const defaultParamStart = expression.parameters.findIndex(endsExpectedArguments);
  return {
    params: expression.parameters.map(() => DYNAMIC),
    returnType: DYNAMIC,
    ...(defaultParamStart < 0 ? {} : { defaultParamStart }),
  };
}

/**
 * (#7354 Fa) A script `var` that holds its closure initializer from its declaration on: a top-level
 * statement's declarator of the program's only startup source (`programDynamicContracts`), whose binding nothing
 * else writes (`preparedBindingRewritten`, which sees every write on this path). from-ast keeps the closure on the
 * binding's module-init scope entry when it lowers the store, so only module-init code after the declaration, outside
 * every function, sees it: there the slot holds exactly that closure, and a call through the name is the closure's
 * direct call.
 */
function staticFunctionValue(
  checker: ts.TypeChecker,
  policy: LanePolicy,
  startupSources: readonly ts.SourceFile[],
  declaration: ts.VariableDeclaration,
): boolean {
  const { name } = declaration;
  const initializer = declaration.initializer && stripParens(declaration.initializer);
  if (
    startupSources.length !== 1 ||
    !initializer ||
    !(ts.isFunctionExpression(initializer) || ts.isArrowFunction(initializer)) ||
    !sourceDynamicClosureSignature(policy, initializer) ||
    !isTopLevelStatementDeclaration(declaration) ||
    !ts.isIdentifier(name)
  )
    return false;
  return !preparedBindingRewritten(checker, name);
}

/** Whether `method`'s own code holds a `super`: (#8329) not one of a class inside it, which has its own home. */
function referencesOwnSuper(method: ts.MethodDeclaration): boolean {
  const isSuper = (node: ts.Node) => node.kind === ts.SyntaxKind.SuperKeyword;
  return forEachOwnScopeUse([...method.parameters, method.body!], isSuper, () => true) === true;
}

/** The lane has the native dynamic carrier (wasmgc standalone). */
export function nativeDynamicLane(policy: SourcePolicy): boolean {
  return policy.backend === "wasmgc" && policy.target === "standalone";
}

/** (#7354 F1b) Closures are function objects: the native lane, where a function object's `name` is a native string. */
export function createsFunctionObjects(policy: SourcePolicy): boolean {
  return nativeDynamicLane(policy) && policy.stringConst?.storage === "native";
}

/**
 * (#7829) The program's carrier-export projection: on the native lane a non-numeric export is a global of the
 * dynamic-value carrier, a function without a primitive signature its function value (`exportsAsValue`). WIT maps no
 * carrier, so a `--wit` program has none. The compiler asks this once for the preparation input, and the presentation checks it.
 */
export function exportCarrierProjection(
  policy: SourcePolicy,
  wit: boolean | object | undefined,
): "standalone-native" | undefined {
  return nativeDynamicLane(policy) && !wit ? "standalone-native" : undefined;
}

/** (#7354 H) The dynamic-value contracts of one program's sources, over its provenance. */
export interface ProgramDynamicContracts extends SourceDynamicProvenance {
  readonly sharedFunctionOwner?: IrUnitId;
  readonly evalGlobalNames: ReadonlySet<string>;
  readonly scriptVarProperties?: ReturnType<typeof scriptVarProperties>;
  /** (#7672) The entry's `var`s that repeat a global of the realm (`valuelessGlobalVars`). */
  readonly repeatedGlobals: RepeatedGlobals;
  /** Whether the binding of `node` is a property of the global object, so it has no storage of its own. */
  readonly declaresGlobalProperty: (node: ts.Node) => boolean;
  /** An implementation is needed only if a retained lowered function actually called it. */
  readonly propertyReadBase?: (functions: readonly IrFunction[]) => IrFunction | undefined;
  /** (#7354 F1b, #7840) The top-level declarations read as values (`function-declaration-values.ts`). */
  readonly declarationValues: readonly ValueDeclaration[];
  /** (#7372 2a) The script's Annex B block functions (`annexb-block-function-values.ts`). */
  readonly blockFunctions: readonly AnnexBBlockFunction[];
  /** The dynamic (or host Promise) contract of a parameter of `declaration`, if any. */
  readonly parameter: (declaration: ts.FunctionDeclaration, parameter: ts.ParameterDeclaration) => IrType | undefined;
  /** The dynamic result contract of `declaration`, or natively its Boolean carrier, if any. */
  readonly result: (declaration: ts.FunctionDeclaration) => IrType | undefined;
  /**
   * An unannotated result typed by the ordinary pipeline's propagation (`propagated`). Where it has no type, the
   * result is void when the body returns no value, else a refusal naming the checker's type (`return n as
   * unknown`) rather than a void result a call would trip over later.
   */
  readonly propagatedResult: (
    declaration: ts.FunctionDeclaration,
    propagated: IrType | null | undefined,
  ) => IrType | null;
  /**
   * from-ast lowers a dynamic value only where the lane has its carrier. (#7354 T) That carrier is the raw
   * `externref`: `null` is its null reference (from-ast's dynamic `null` literal and `=== null` test), and a
   * catch binding reads the exception payload as the dynamic value (provenance models it: a local without an
   * initializer). Invariant: every payload that can reach a catch is in the admitted set (a dynamic value, a boxed
   * number, `null`) or an Error object, including the ReferenceError a module binding's TDZ guard throws.
   * The throw/catch coverage for admitted payloads and remaining refusals lives in tests/issue-7354-x-dynamic-throw.test.ts.
   */
  readonly resolver: {
    readonly resolveDynamic?: () => ValType;
    readonly dynamicCarrierIsExternref?: () => boolean;
    readonly localNeedsDynamicCarrier?: (declaration: ts.VariableDeclaration) => boolean;
    readonly withFallbackIsGlobalProperty?: (id: ts.Identifier, outer: ts.WithStatement) => boolean;
    readonly unboundGlobalName?: (node: ts.Identifier) => UnboundGlobalName | undefined;
    /** (#7354 Fa) The all-dynamic signature of an unannotated function expression, if the lane admits one. */
    readonly dynamicClosureSignature?: (expression: ts.FunctionLikeDeclaration) => Signature | undefined;
    /** (#7354 Fa) {@link staticFunctionValue}. */
    readonly staticFunctionValue?: (declaration: ts.VariableDeclaration) => boolean;
    /** (#7354 F1b) Closures are function objects (`function-object-lowering.ts`). */
    readonly createsFunctionObjects?: () => boolean;
    /** (#8004) The program creates a function value (`ProgramObjects.functions`): a call through a value has a dispatcher. */
    readonly createsFunctionValues?: () => boolean;
    /** (#8109) A for-of and an array pattern iterate by the protocol (`iteratesByProtocol`). */
    readonly iteratesByProtocol?: () => boolean;
    /** (#7354 O1) `pristineBuiltinGlobal`: the identifier reads the unchanged global built-in of its name. */
    readonly isPristineBuiltinGlobal?: (identifier: ts.Identifier) => boolean;
    /** (#8754) `unchangedGlobalMember`: the unchanged built-in a member of the global object reads, by catalog id. */
    readonly unchangedGlobalMember?: (expr: ts.Expression) => string | undefined;
    /**
     * (#7773, #7713) `identifier` is the primordial `Symbol`, used only as `typeof Symbol` or as the key
     * `Symbol.iterator`, in a program that no source can replace it in (`programIsolatesSymbol`).
     */
    readonly isolatedSymbolBinding?: (identifier: ts.Identifier) => boolean;
    readonly heldRealmObject?: (name: string) => string | undefined;
    /** (#7350) `foldsBuiltinMember`: the member rule, a fold of `X.k` (the identifier is `X`) reads the built-in. */
    readonly foldsBuiltinMember?: (identifier: ts.Identifier) => boolean;
    /**
     * (#7354 C2) Some function expression binds its own `this` (`closureCodeStrictness`): a direct call of a closure
     * installs no receiver, so then every call of a closure value is the dispatcher's, which installs one.
     */
    readonly closuresBindReceivers?: () => boolean;
    readonly closuresReadArgumentsEntry?: () => boolean;
    /** (#7354 O7) A dynamic value's named member takes a compound write (from-ast `lowerDynamicMemberCompound`). */
    readonly dynamicCompoundMemberWrites?: () => boolean;
    /** (#7354 C2) {@link ProgramDynamicContracts.codeStrictness} of a function expression. */
    readonly closureCodeStrictness?: CodeStrictness;
    /**
     * (#7557) Where closures are function objects and a call through a value may reach a built-in
     * (`callsBuiltinsThroughValues`), module-init installs the realm's built-in caller.
     */
    readonly realmBuiltinCaller?: () => boolean;
    /** (#8071) The program holds the Promise family: module-init ends with the drain of the realm's job queue. */
    readonly realmJobs?: () => boolean;
    /**
     * (#7471) The helper a `delete` of a member calls: its enclosing code's strictness, the rule a dynamic PutValue's
     * failure follows (unknown code is strict, as there).
     */
    readonly dynamicDeleteSymbol?: (site: ts.DeleteExpression) => string;
    /** (#7471) A function-local object reaches a delete as the raw externref, which is the carrier's value. */
    readonly dynamicDeleteBoxesExternref?: () => boolean;
    /** (#7377) for-in over a dynamic receiver through the realm's key snapshot (`FOR_IN_PLAN`). */
    readonly dynamicForInPlan?: () => typeof FOR_IN_PLAN;
    /** (#7609) The source's top-level `this` binding. */
    readonly topLevelThis?: TopLevelThisPlan;
  };
  /**
   * (#7363 A4) Some sloppy function binds ambient `this`, which a plain call makes the global object, and lets it
   * escape (`ownThisEscapes`): a global-object value may then write any global, which `pristineBuiltinGlobal` does not
   * see. Admission asks it (`refuseUnadmittedLiteralEvalSites`); no lowering does.
   */
  readonly ambientThisMayBeGlobal: boolean;
  /**
   * (#7260) The strictness of a function's or a script's code (`functionCodeStrict`), and (#7354 C2) where the code is
   * a function on the native lane whose closures are function objects and that reads its own `this`, the strictness
   * it binds `this` with (`ambientThisStrict`, C2-D2): the receiver the dispatcher installed, read once at entry. In a
   * program that creates no function value nothing calls through the dispatcher, so `this` stays unbound there.
   */
  readonly codeStrictness: CodeStrictness;
  /**
   * {@link legalizeSourceDynamicValues} for the functions lowered from `roots`. `converts` names an admitted conversion
   * call (#7354 T `isNaN(v)`, #7350 B3a `Number(v)`, `String(v)`, `Boolean(v)`) or (#8141) a literal `Function` site,
   * whose pieces the compile converts: it converts its arguments itself, so an argument has no implicit flow into its
   * parameter, and its value is the conversion's primitive or a fresh function object, never dynamic.
   */
  readonly legalize: (
    roots: ts.FunctionLikeDeclaration | readonly ts.Statement[],
    functions: readonly IrFunction[],
    owners: RefusalOwners,
    converts: (call: ts.CallExpression | ts.NewExpression) => boolean,
  ) => readonly IrFunction[];
  /**
   * (#7777) {@link legalize} for a derived function a pass made after lowering: it is lowered from no source, so
   * only its own operations are legalized.
   */
  readonly legalizeDerived: (fn: IrFunction, owners: RefusalOwners) => IrFunction;
}

/** (#7354 U) What the legalization needs to give its refusals an owner (`abort-bodies.ts`). */
export interface RefusalOwners {
  /** The declaration a lowered function was lowered from. */
  readonly declarationOf: (unit: IrUnitId) => ts.Node | undefined;
  /** The function's body is the abort: its statements were never lowered, so no rule reads them. */
  readonly aborted: (fn: ts.FunctionLikeDeclaration) => boolean;
  /**
   * (#7486) The program-wide id of a run-time abort site in `fn` with `reason`, where the build records them; (#7732)
   * `shared`: the program's one site with `reason`.
   */
  readonly abortSite: (fn: IrFunction, reason: string, shared?: boolean) => number | undefined;
}

export interface DynamicSourceInput {
  readonly checker: ts.TypeChecker;
  /** The oracle binding resolution asks; absent: the checker's. */
  readonly oracle?: TypeOracle;
  readonly policy: SourcePolicy;
  readonly entrySource?: ts.SourceFile;
  /** (#7829) The entry's carrier exports (`exportCarrierProjection`); absent: none. */
  readonly exportCarrierProjection?: "standalone-native";
  /** Explicit goal for the entry only. */
  readonly entrySourceGoal?: "script" | "module";
  readonly codeStrictness?: (node: ts.Node) => boolean;
  readonly inventoryOptions?: {
    readonly resolvedDependencies?: ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]>;
  };
}

/**
 * The units that can own the program's shared functions (`shared-functions.ts`). A re-export-only entry has no
 * initializer, so the first startup source with one lends its own; when any source code runs does not change. A graph
 * of functions alone has no such unit: a real terminal then gives the functions their provenance, without a startup
 * call.
 */
export function sharedFunctionOwners(
  entry: ts.SourceFile,
  startupSources: readonly ts.SourceFile[],
  identity: Pick<IrPlanningIdentityContext, "moduleInitUnitIdBySourceFile" | "sourceIdBySourceFile">,
  terminals: readonly { readonly id: IrUnitId; readonly sourceId: IrSourceId }[],
  entryOwner?: IrUnitId,
): { readonly sharedFunctionInitializer?: IrUnitId; readonly sharedFunctionFallback?: IrUnitId } {
  const initializers = identity.moduleInitUnitIdBySourceFile;
  const startupIds = new Set(startupSources.map((source) => identity.sourceIdBySourceFile.get(source)));
  return {
    sharedFunctionInitializer: [entry, ...startupSources].map((source) => initializers.get(source)).find(Boolean),
    sharedFunctionFallback: entryOwner ?? terminals.find((unit) => startupIds.has(unit.sourceId))?.id,
  };
}

/**
 * `allocations` is the producer's registry: (#7354 Fa) the legalization re-types the closure sites in it. `input` is
 * the producer's: its checker, policy and the compiler's answer to the strictness of a piece of code. (#7363 A3)
 * `startupSources` are the sources startup runs, every one but the literal dynamic-code sources (#7487). The answers
 * that need the program's only script to run first are asked over them: the script-var homes
 * (`irOwnedScriptVarHome`), the function declarations read as values, the Annex B block functions and the static
 * function values. Every other answer here reads the whole program. (#7487) `literalCode`: the program's literal
 * dynamic-code sites. A `Function` site makes a value of its source's declaration as a declaration read as a value
 * does; no site runs code the program does not hold, so none hides a global binding's write.
 * (#7350 B3e) `numberFormatOwner`: the source whose radix formatter Number.prototype.toString(radix) calls, the entry.
 * (#7777, #8455) `sharedFunctionInitializer` owns the program's shared functions; where no startup source has an
 * initializer, `sharedFunctionFallback` owns those a program cannot do without ({@link sharedFunctionOwners}).
 * (#8093) `moduleExports`: the program's export resolution, which
 * names the binding a namespace import's member reads.
 */
export function programDynamicContracts(
  input: DynamicSourceInput,
  sourceFiles: readonly ts.SourceFile[],
  allocations: AllocSiteRegistry,
  startupSources: readonly ts.SourceFile[],
  {
    literalCode = NO_LITERAL_DYNAMIC_CODE,
    numberFormatOwner,
    sharedFunctionInitializer,
    sharedFunctionFallback,
    identity,
    propertyReadBase,
    moduleExports,
  }: {
    readonly literalCode?: LiteralDynamicCodeSites;
    readonly numberFormatOwner: IrSourceId;
    readonly sharedFunctionInitializer?: IrUnitId;
    readonly sharedFunctionFallback?: IrUnitId;
    readonly identity: Pick<IrPlanningIdentityContext, "moduleInitUnitIdBySourceFile">;
    readonly propertyReadBase?: IrFunctionIdentity;
    readonly moduleExports: ModuleExports;
  },
): ProgramDynamicContracts {
  const { checker } = input;
  // The lane asks this of an exported declaration at each of its contract queries: answer once per declaration.
  const valueExports = new Map<ts.FunctionDeclaration, boolean>();
  const exportedAsValue = (fn: ts.FunctionDeclaration): boolean => {
    let answer = valueExports.get(fn);
    if (answer === undefined) valueExports.set(fn, (answer = exportsAsValue(checker, fn, input)));
    return answer;
  };
  const hostCalled = (fn: ts.FunctionDeclaration): boolean =>
    hasModifier(fn, ts.SyntaxKind.ExportKeyword) && exportLeavesProgram(fn, input) && !exportedAsValue(fn);
  const policy: LanePolicy = { ...input.policy, hostCalled };
  // (#7354 O2, O2b) What the source allows its objects: one answer every group asks.
  const functionObjects = createsFunctionObjects(policy);
  const declarationValues = functionObjects
    ? declarationsReadAsValues(
        checker,
        startupSources,
        sourceFiles,
        moduleExports,
        (fn) =>
          identity.moduleInitUnitIdBySourceFile.has(fn.getSourceFile()) &&
          !fn.asteriskToken &&
          !hasModifier(fn, ts.SyntaxKind.AsyncKeyword) &&
          fn.parameters.every(
            (parameter) => sourceDynamicParameter(checker, policy, fn, parameter)?.kind === "dynamic",
          ),
        exportedAsValue,
      )
    : [];
  const blockFunctions = functionObjects ? scriptBlockFunctions(startupSources) : [];
  const sourceGoal = planSourceGoal(input.entrySource ?? startupSources[0], input.entrySourceGoal, startupSources);
  // Every verified global eval text executes against the entry's global object. Only the
  // startup Script instantiates its properties; eval's own function activations stay separate.
  const globalEvalSources = new Set(literalCode.evalCalls.values());
  const literalFunctions = new Set(literalCode.functionSites.values());
  const entry = startupSources[0];
  const isScript = entry !== undefined && sourceGoal(entry) === "script";
  const scriptReceiverWrites =
    isScript &&
    !globalEvalSources.size &&
    !literalCode.isolatedEvalOwners?.size &&
    sourceFiles.every((source) => source === entry || literalFunctions.has(source));
  const onlyEntryAndGlobalEval =
    !literalCode.isolatedEvalOwners?.size &&
    sourceFiles.every((source) => source === startupSources[0] || globalEvalSources.has(source));
  const ownsGlobalObject =
    nativeDynamicLane(policy) && startupSources.length === 1 && (onlyEntryAndGlobalEval || scriptReceiverWrites);
  const repeatedGlobals: RepeatedGlobals =
    ownsGlobalObject && isScript ? valuelessGlobalVars(entry, sourceFiles) : new Map();
  const globals: RealmGlobals = {
    isPristineGlobal: pristineBuiltinGlobal(checker, sourceFiles, repeatedGlobals),
    foldsBuiltinMember: foldsBuiltinMember(checker, sourceFiles, repeatedGlobals),
  };
  let isolated: boolean | undefined;
  const isolatedSymbolBinding = (node: ts.Identifier): boolean =>
    functionObjects &&
    node.text === "Symbol" &&
    globals.isPristineGlobal(node) &&
    (isolated ??= programIsolatesSymbol(checker, sourceFiles, sourceGoal));
  const topLevelThis = planTopLevelThis(sourceGoal);
  const evalGlobalNames = new Set(
    [...(literalCode.publishingEvalSources?.values() ?? [])].flatMap((names) => [...names]),
  );
  const propertyVars = ownsGlobalObject
    ? scriptVarProperties(
        checker,
        startupSources[0]!,
        sourceFiles,
        (node) => topLevelThis(node) === "script",
        globals,
        scriptReceiverWrites,
        isScript,
        evalGlobalNames,
        repeatedGlobals,
      )
    : undefined;
  const source = programObjects(
    sourceFiles,
    // (#8093) A `*default*` home holds an expression's value, no function object of the program's.
    declarationValues.some((declaration) => !ts.isExportAssignment(declaration)) ||
      blockFunctions.length > 0 ||
      (functionObjects &&
        (literalCode.functionSites.size > 0 ||
          [...(literalCode.publishingEvalSources?.keys() ?? [])].some((file) =>
            file.statements.some(ts.isFunctionDeclaration),
          ))),
    globals,
    topLevelThis,
    isolatedSymbolBinding,
    propertyVars?.resolves,
    {
      codeStrictness: input.codeStrictness,
      generatorObjects: nativeDynamicLane(policy),
      stringTyped: stringTypedOf(checker),
      declaresMember: declaresMemberOf(checker),
    },
  );
  // (#7557) The realm's built-in caller is a function value the dispatcher calls, as a source closure is.
  const builtinCaller = functionObjects && callsBuiltinsThroughValues(source);
  const functions = source.functions || builtinCaller;
  const readBase =
    propertyReadBase && nativeDynamicLane(policy)
      ? { ref: irUnitFuncRef(propertyReadBase), usedBy: new WeakSet<IrFunction>() }
      : undefined;
  const receiverFree = literalCode.isolatedEvalOwners;
  const codeStrictness: ProgramDynamicContracts["codeStrictness"] = (code) => {
    const functionCodeStrict = input.codeStrictness?.(code);
    return functionObjects &&
      functions &&
      functionCodeStrict !== undefined &&
      isReceiverBindingFunction(code) &&
      !receiverFree?.has(code) &&
      readsAmbientThisGlobal(code)
      ? { functionCodeStrict, ambientThisStrict: functionCodeStrict }
      : { functionCodeStrict };
  };
  const receivers = receiverBindings(checker, sourceFiles, codeStrictness, literalCode);
  // A sloppy receiver binding can produce the realm global object or a primitive wrapper (OrdinaryCallBindThis).
  const objects = receivers.coercesReceiver
    ? {
        ...source,
        functions,
        present: true,
        globalObject: true,
        wrappers: new Set(NATIVE_WRAPPER_CONSTRUCTORS),
        mayHoldStringObjects: true,
      }
    : { ...source, functions };
  const provenance = sourceDynamicProvenance(
    input,
    sourceFiles,
    startupSources,
    globals,
    nativeDynamicLane(policy),
    moduleExports,
    input.entrySource,
    (id) => evalGlobalNames.has(id.text) || propertyVars?.resolves(id) === true,
    (declaration, carries) => sourceDynamicResult(checker, policy, declaration, carries) !== undefined,
    // (#8049) A closure's parameter holds the dynamic value under its all-dynamic signature.
    (declaration, parameter) =>
      ts.isFunctionDeclaration(declaration)
        ? sourceDynamicParameter(checker, policy, declaration, parameter)?.kind === "dynamic"
        : allDynamicClosure(policy, declaration as ts.FunctionLikeDeclaration),
  );
  // A program without a startup initializer: Array.toString can call join, whose length and elements may themselves
  // require ToPrimitive, and (#8363) JSON.stringify's serializer re-enters itself for a nested container, cycles only
  // a lifted call breaks; and the built-in caller, made by every module's initializer, calls shared functions alone.
  // Other such programs still convert in place.
  const sharedFunctionOwner =
    sharedFunctionInitializer ??
    (builtinCaller || objects.realmFamilies.has("array") || objects.realmFamilies.has("json")
      ? sharedFunctionFallback
      : undefined);
  let program: LegalizationProgram | undefined;
  const legalizationProgram = (): LegalizationProgram =>
    (program ??= {
      objects,
      catches: sourceFiles.some(readsCatchPayload),
      sharedBuiltinCaller: builtinCaller,
      sharedToPrimitive: sharedFunctionOwner !== undefined,
      observesNewTarget: receivers.observesNewTarget,
      // (#7350 B3e) The entry's radix formatter, for Number.prototype.toString(radix).
      numberFormatRadix: numberFormatRadixSupportDeclarations(numberFormatOwner).implementation.ref,
    });
  return {
    ...provenance,
    sharedFunctionOwner,
    evalGlobalNames,
    bindingHomes: { ...provenance.bindingHomes, repeatedGlobals },
    scriptVarProperties: propertyVars,
    repeatedGlobals,
    declaresGlobalProperty: (node) => propertyVars?.owns(node) === true || repeatedGlobals.has(node),
    declarationValues,
    blockFunctions,
    codeStrictness,
    ambientThisMayBeGlobal: receivers.ambientThisMayBeGlobal,
    parameter: (declaration, parameter) => sourceDynamicParameter(checker, policy, declaration, parameter),
    resolver: nativeDynamicLane(policy)
      ? {
          resolveDynamic: () => ({ kind: "externref" }),
          dynamicCarrierIsExternref: () => true,
          localNeedsDynamicCarrier: provenance.localNeedsDynamicCarrier,
          withFallbackIsGlobalProperty: (id, outer) => {
            if (
              !scriptReceiverWrites ||
              startupSources.length !== 1 ||
              id.getSourceFile() !== entry ||
              excludedGlobalKey(id.text)
            )
              return false;
            return declaredOnlyByThisWrites(checker, id.text, outer);
          },
          unboundGlobalName: unboundProgramGlobal(
            checker,
            sourceFiles,
            literalDynamicCodeCallees(literalCode),
            literalCode.lexicalBlockEvalSources,
          ),
          dynamicClosureSignature: (expression) => sourceDynamicClosureSignature(policy, expression),
          staticFunctionValue: (declaration) =>
            !propertyVars?.owns(declaration) &&
            !receivers.closuresBindReceivers &&
            staticFunctionValue(checker, policy, startupSources, declaration),
          closuresBindReceivers: () => receivers.closuresBindReceivers,
          closuresReadArgumentsEntry: () => receivers.closuresReadArgumentsEntry,
          dynamicCompoundMemberWrites: () => true,
          createsFunctionObjects: () => functionObjects,
          createsFunctionValues: () => functions,
          iteratesByProtocol: () => iteratesByProtocol(objects),
          isPristineBuiltinGlobal: globals.isPristineGlobal,
          unchangedGlobalMember: unchangedGlobalMember(
            checker,
            sourceFiles,
            literalDynamicCodeCallees(literalCode),
            (node) => topLevelThis(node) === "script" || readsGlobalThisObject(node, globals.isPristineGlobal),
          ),
          isolatedSymbolBinding,
          heldRealmObject: (name) => {
            const object = realmObjectOf(name);
            return object && objects.realmFamilies.has(object.family) ? object.id : undefined;
          },
          foldsBuiltinMember: globals.foldsBuiltinMember,
          closureCodeStrictness: codeStrictness,
          realmBuiltinCaller: () => builtinCaller,
          realmJobs: () => builtinCaller && source.realmFamilies.has("promise"),
          dynamicDeleteSymbol: (site) => irDynamicDeleteHelperName(input.codeStrictness?.(site) !== false),
          dynamicDeleteBoxesExternref: () => true,
          dynamicForInPlan: () => FOR_IN_PLAN,
          topLevelThis,
        }
      : {},
    result: (declaration) =>
      sourceDynamicResult(checker, policy, declaration, provenance.carries) ??
      sourceBooleanResult(checker, policy, declaration),
    propagatedResult: (declaration, propagated) => propagatedResult(checker, declaration, propagated),
    ...(readBase && propertyReadBase
      ? {
          propertyReadBase: (functions: readonly IrFunction[]) =>
            functions.some((fn) => readBase.usedBy.has(fn))
              ? buildSharedPropertyReadBase(propertyReadBase, allocations, { objects, catches: false })
              : undefined,
        }
      : {}),
    legalize: (roots, functions, owners, converts) => {
      if (nativeDynamicLane(policy) && !("kind" in roots)) refuseScriptVarOfRealmGlobal(sourceFiles, repeatedGlobals);
      return legalizeSourceDynamicValues(
        checker,
        policy,
        roots,
        functions,
        provenance,
        sourceFiles,
        globals,
        allocations,
        // The selector's demand is read off the source units' lowering, before a derived helper is legalized
        // (`legalizeDerived`): only this legalization may call it.
        {
          ...legalizationProgram(),
          ownDataGroups: nativeDynamicLane(policy),
          ...(readBase ? { propertyReadBase: readBase } : {}),
        },
        owners,
        converts,
      );
    },
    legalizeDerived: (fn, owners) => {
      const retargeted = retargetNumberToString(fn);
      const legalized = legalizeOwnDynamicValues(retargeted, allocations, legalizationProgram(), owners);
      legalizeDynamicAllocations([legalized], allocations);
      return legalized;
    },
  };
}

/** Whether no declaration but writes of `this.name = …` binds `name` in the scope of `outer`. */
function declaredOnlyByThisWrites(checker: ts.TypeChecker, name: string, outer: ts.Node): boolean {
  const symbol = checker.resolveName(name, outer, ts.SymbolFlags.Value, false);
  return (
    !symbol ||
    (!!symbol.declarations?.length &&
      symbol.declarations.every(
        (d) =>
          ts.isBinaryExpression(d) &&
          d.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(d.left) &&
          d.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
          d.left.name.text === name,
      ))
  );
}

/** {@link ProgramDynamicContracts.propagatedResult} */
function propagatedResult(
  checker: ts.TypeChecker,
  declaration: ts.FunctionDeclaration,
  propagated: IrType | null | undefined,
): IrType | null {
  if (propagated || !irFunctionBodyReturnsValue(declaration.body!)) return propagated ?? null;
  const result = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(declaration)!);
  // `return undefined;` is the void result a call reads as `undefined`.
  if (result.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) return null;
  throw new IrUnsupportedError(
    "type-resolution-unsupported",
    "build",
    `function ${functionName(declaration)} returns ${checker.typeToString(result)}, which has no Prepared result contract`,
  );
}

/**
 * (#7773) No source can replace the global `Symbol` binding by a route the pristine-name proof does not see: none runs
 * dynamic code or spells a global-object alias. (#7713) A Script's own `this` is the global object too, so it may only
 * be the object of static member accesses (`ownThisEscapes`), whose writes of `Symbol` (`this.Symbol = …`) the
 * pristine proof counts. The file-wide census (`sourceMayWriteGlobalObject`) cannot answer this: it counts every
 * function's `this` as the global object, which a sloppy plain call makes it elsewhere, and so refuses acorn.
 * (#7737) A sloppy function's plain call binds the global object as `this` (`dynamicCurrentThis`). One run-time
 * condition keeps code from writing `Symbol` through the global object it receives that way; it must extend this
 * proof when it lifts. A member access on the Script global object aborts instead of looking the key up
 * (`builtins:findOwn`), so a sloppy function's `this[k] = …` never stores on it, and
 * an accessor it inherits (`Object.defineProperty(Object.prototype, "x", { get })`, then `this.x`) never runs with
 * it as receiver.
 */
function programIsolatesSymbol(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  sourceGoal: SourceGoalPlan,
): boolean {
  const ambient = makeIrAmbientBindingPredicate(checker, "no-user");
  const isGlobalAlias = (node: ts.Node): boolean =>
    ts.isIdentifier(node) &&
    GLOBAL_ALIASES.has(node.text) &&
    (checker.getSymbolAtLocation(node) === undefined || ambient(node));
  const usesGlobalAlias = (root: ts.Node): boolean => {
    const pending: ts.Node[] = [root];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (isGlobalAlias(node)) return true;
      ts.forEachChild(node, (child) => void pending.push(child));
    }
    return false;
  };
  return sourceFiles.every(
    (file) =>
      !sourceRunsDynamicCode(file) &&
      !usesGlobalAlias(file) &&
      (sourceGoal(file) === "module" || !ownThisEscapes(file, GLOBAL_ALIASES)),
  );
}

/**
 * One pass over every non-arrow function-like. (#7354 C2) `closuresBindReceivers`: some function expression or (#7840)
 * class member, which only the dispatcher calls, binds its own `this` from the dispatcher's receiver
 * (`ambientThisStrict`, defined only where functions are values). (#7363 A4) `ambientThisMayBeGlobal`: some
 * function that is not known strict reads its ambient `this` and lets it escape. That one is judged from the code's
 * own strictness, whether or not functions are values: a sloppy plain call gives the global object too (#7737).
 * (#7844) `observesNewTarget`: some callable takes [[Construct]]'s record as its new.target: a class, whose [[Call]]
 * throws without it, or a function that reads it (`isNewTargetObserver`).
 * (#7737) `coercesReceiver`: some sloppy function binds its receiver, so `dyn.current_this` can produce the global
 * object or a primitive wrapper.
 */
function receiverBindings(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  codeStrictness: CodeStrictness,
  code: LiteralDynamicCodeSites,
): {
  readonly closuresBindReceivers: boolean;
  readonly closuresReadArgumentsEntry: boolean;
  readonly ambientThisMayBeGlobal: boolean;
  readonly observesNewTarget: boolean;
  readonly coercesReceiver: boolean;
} {
  const receiverFreeEval = new Set([...(code.syntaxErrorEvalSites ?? []), ...(code.privateEvalSites?.keys() ?? [])]);
  const checksEval =
    (code.completionSources?.size ?? 0) > 0 ||
    (literalEvalSites(code).length > 0 &&
      mayWriteGlobalKey(checker, sourceFiles, "eval", literalDynamicCodeCallees(code)));
  let closuresBindReceivers = false;
  let closuresReadArgumentsEntry = false;
  let observesNewTarget = false;
  let ambientThisMayBeGlobal = false;
  let coercesReceiver = false;
  const visit = (node: ts.Node): void => {
    observesNewTarget ||= isClassDefinition(node) || isNewTargetObserver(node);
    if (checksEval && ts.isIdentifier(node) && GLOBAL_ALIASES.has(node.text) && !isNonReferenceName(node))
      ambientThisMayBeGlobal ||= receiverValueEscapes(node, GLOBAL_ALIASES);
    // (#8383) A rest parameter's Array is made of the entry's count and extras, an arrow's too.
    closuresReadArgumentsEntry ||= ts.isParameter(node) && node.dotDotDotToken !== undefined;
    if (isReceiverBindingFunction(node)) {
      const { functionCodeStrict, ambientThisStrict } = codeStrictness(node);
      closuresReadArgumentsEntry ||=
        readsOwnArgumentsEntry(node) || materializesStableArguments(node, functionCodeStrict !== undefined);
      coercesReceiver ||= ambientThisStrict === false;
      closuresBindReceivers ||=
        (ts.isFunctionExpression(node) || isClassMemberDeclaration(node)) && ambientThisStrict !== undefined;
      ambientThisMayBeGlobal ||=
        !code.isolatedEvalOwners?.has(node) &&
        functionCodeStrict !== true &&
        readsAmbientThisGlobal(node) &&
        ownThisEscapes(node, GLOBAL_ALIASES, receiverFreeEval, code.evalCalls);
    }
    ts.forEachChild(node, visit);
  };
  for (const file of sourceFiles) {
    ambientThisMayBeGlobal ||= checksEval && !ts.isExternalModule(file) && scriptThisEscapes(file, GLOBAL_ALIASES);
    visit(file);
  }
  return {
    closuresBindReceivers,
    closuresReadArgumentsEntry,
    ambientThisMayBeGlobal,
    observesNewTarget,
    coercesReceiver,
  };
}

/**
 * (#7354 D1) The one rule for a dynamic value leaving the dynamic domain. A
 * value that may be dynamic (`carries`: a checker `any`, or since #7354 H a
 * value read from a dynamic home) whose contextual type is not `any` (an
 * argument for a typed parameter, the value returned from a typed result, the
 * initializer or assigned value of a typed binding) would cross into that type
 * with no conversion the source wrote. The Prepared path has no checked unbox
 * yet (a mismatch must convert or throw, never pass), so the flow refuses by
 * name. A store into a binding that itself holds the dynamic value is no such
 * flow, whatever the checker types that binding (`landsInCarrier`). An object
 * spread's source is read by CopyDataProperties, whatever type the literal
 * lands in. An operator that converts explicitly (`+v`, `v * 2`, `v === w`)
 * gives its operand no contextual type; the legalization expresses it or
 * refuses it by name.
 */
function refuseImplicitDynamicFlows(
  checker: ts.TypeChecker,
  policy: LanePolicy,
  roots: readonly ts.Node[],
  { carries, preparedOrdinaryPropertyRead }: SourceDynamicProvenance,
  aborted: RefusalOwners["aborted"],
  globals: RealmGlobals,
  converts: (call: ts.CallExpression | ts.NewExpression) => boolean,
  landingReturns: ReadonlySet<ts.SignatureDeclaration>,
): void {
  const any = checker.getAnyType();
  const visit = (node: ts.Node): void => {
    if ((ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) && aborted(node)) return;
    const { parent } = node;
    const converted =
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression !== node && converts(parent);
    const exempt = (e: ts.Expression) =>
      passedOn(e) ||
      converted ||
      ((ts.isCallExpression(e) || ts.isNewExpression(e)) && converts(e)) ||
      realmBuiltinOperand(e, globals) ||
      ts.isSpreadAssignment(parent) ||
      isAssignmentPatternPart(e) ||
      // (#8668) The plan of the read types the function a getter returns.
      (ts.isPropertyAccessExpression(e) && preparedOrdinaryPropertyRead(e)?.resultType.kind === "callable");
    if (ts.isExpression(node) && !exempt(node) && carries(node)) {
      const contextual = checker.getContextualType(node) ?? inferredResult(checker, node);
      if (
        contextual !== undefined &&
        contextual !== any &&
        !landsInCarrier(node, checker, policy, carries, landingReturns)
      )
        throw ownRefusal(
          new IrUnsupportedError(
            "type-resolution-unsupported",
            "build",
            `a dynamic value flows into ${checker.typeToString(contextual)} without a conversion (${ts.SyntaxKind[node.parent.kind]})`,
          ),
          node,
        );
    }
    ts.forEachChild(node, visit);
  };
  roots.forEach(visit);
}

/**
 * (#7685) The checker gives a value returned from an unannotated function no contextual type; the flow is then
 * checked against the result it infers for the declaration, which is the declaration's contract unless its lowered
 * result is the carrier (`landsInCarrier`). An async or generator declaration's returned value is not its result.
 */
function inferredResult(checker: ts.TypeChecker, value: ts.Expression): ts.Type | undefined {
  const fn = ts.isReturnStatement(value.parent) ? ts.findAncestor(value.parent, ts.isFunctionLike) : undefined;
  return fn !== undefined &&
    ts.isFunctionDeclaration(fn) &&
    fn.asteriskToken === undefined &&
    !hasModifier(fn, ts.SyntaxKind.AsyncKeyword)
    ? checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(fn)!)
    : undefined;
}

/**
 * `node`'s value is its parent's (a parenthesis, a conditional's branch, a comma's result, since #7354 T an
 * operand of `||`/`&&`/`??`, which yields one of its operands): the parent's flow counts. A conditional's test has no
 * contextual type, so skipping it too loses no check. (#8622) An element or a property of a literal is held by the
 * realm's array or object as the carrier: only the place the literal itself flows into can type it.
 */
function passedOn(node: ts.Expression): boolean {
  const { parent } = node;
  if (
    ts.isParenthesizedExpression(parent) ||
    ts.isConditionalExpression(parent) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isPropertyAssignment(parent)
  )
    return true;
  if (ts.isShorthandPropertyAssignment(parent)) return parent.name === node;
  if (!ts.isBinaryExpression(parent)) return false;
  const operator = parent.operatorToken.kind;
  return (
    (operator === ts.SyntaxKind.CommaToken && parent.right === node) ||
    operator === ts.SyntaxKind.BarBarToken ||
    operator === ts.SyntaxKind.AmpersandAmpersandToken ||
    operator === ts.SyntaxKind.QuestionQuestionToken
  );
}

/**
 * (#7354 F2, P1) `value` is an argument of the dispatcher's call, which takes every argument as a carrier whatever the
 * lib types it: a method call on a dynamic receiver (`o.hasOwnProperty(k)`'s `PropertyKey`) or (#7580) a call through
 * a dynamic value (`var d = Object.defineProperty; d(o, k, { value: v })`), which a direct call of a source function is
 * not (its parameters keep their contracts). (#7961) `new` of a dynamic value is the dispatcher's [[Construct]].
 */
function carrierArgument(value: ts.Expression, checker: ts.TypeChecker, carries: Carries): boolean {
  const call = value.parent;
  if (!(ts.isCallExpression(call) || ts.isNewExpression(call)) || !call.arguments?.includes(value)) return false;
  const callee = call.expression;
  return (
    (carries(callee) && (ts.isNewExpression(call) || sourceFunctionCallee(checker, call) === undefined)) ||
    ((ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) && carries(callee.expression))
  );
}

/**
 * (#7928) A value a binding pattern reads by [[Get]]s (`lowerDynamicBindingPattern`) as a dynamic value: a pattern's
 * initializer or a pattern element's default, whose contextual type is the pattern's implied type.
 */
function destructuredValue(value: ts.Expression): boolean {
  const { parent } = value;
  if (ts.isBindingElement(parent)) return parent.initializer === value;
  return (
    (ts.isVariableDeclaration(parent) || ts.isParameter(parent)) &&
    parent.initializer === value &&
    !ts.isIdentifier(parent.name)
  );
}

/**
 * `value` lands where the dynamic value is held, whatever the checker types that place: stored by `=` or a logical
 * assignment into a binding that may hold it, or an argument for a parameter whose contract is dynamic (the checker
 * types an unannotated parameter from its default). A syntactically annotated binding, parameter or result never holds the
 * dynamic value, so the flow into it stays checked; (#7667) an unannotated binding's initializer and an unannotated
 * function's returned value generally have no contextual type, since no JSDoc tag is parsed on this lane.
 * For a return, use its lowered source signature to check where the value lands.
 */
function landsInCarrier(
  value: ts.Expression,
  checker: ts.TypeChecker,
  policy: LanePolicy,
  carries: Carries,
  landingReturns: ReadonlySet<ts.SignatureDeclaration>,
) {
  const { parent } = value;
  if (ts.isBinaryExpression(parent))
    return parent.right === value && storesRightOperand(parent.operatorToken.kind) && carries(parent.left);
  if (destructuredValue(value)) return true;
  if (ts.isReturnStatement(parent)) {
    const owner = ts.findAncestor(parent, ts.isFunctionLike);
    // (#8329) A member closure is no unit `landingReturns` could name: its contract's result is the carrier.
    return owner !== undefined && (landingReturns.has(owner) || isMemberClosure(owner));
  }
  // An arrow's concise body is its returned value.
  if (ts.isArrowFunction(parent)) return landingReturns.has(parent);
  if (carrierArgument(value, checker, carries)) return true;
  if (!ts.isCallExpression(parent) || parent.expression === value) return false;
  const access = parent.expression;
  if (ts.isPropertyAccessExpression(access) && primitiveRealmMethodCall(access, checker)) return true;
  const callee = sourceFunctionCallee(checker, parent);
  if (callee === undefined) return false;
  const parameter = callee.parameters[parent.arguments.indexOf(value)];
  return parameter !== undefined && sourceDynamicParameter(checker, policy, callee, parameter)?.kind === "dynamic";
}

/** (#7354 G1) The script's top level owns its `var`s: a bare one of a global the realm serves refuses by name. */
function refuseScriptVarOfRealmGlobal(sourceFiles: readonly ts.SourceFile[], repeated: RepeatedGlobals): void {
  const aliasing = scriptVarOfRealmGlobal(sourceFiles, repeated);
  if (!aliasing) return;
  const name = aliasing.name.getText();
  throw ownRefusal(
    new IrUnsupportedError(
      "type-resolution-unsupported",
      "build",
      `script var '${name}' binds the global's existing ${name}, which this path does not read through it`,
    ),
    aliasing,
  );
}

/**
 * (#7354 D1) On the native dynamic lane every function lowered from `declaration` is legalized to the
 * intrinsic/externref form; an operation without a Prepared intrinsic is a named refusal, and a function without a
 * dynamic value is returned unchanged. (#7354 M1) This used to depend on the program having a dynamic contract (an
 * `any`, an untyped parameter, a script var's dynamic home, a catch binding, a `typeof` of an absent name): a function
 * that from-ast gave a dynamic value without one (a member read off a function-local object, a string under unary
 * `+`) kept it unlegalized, and the projection's validator met a `dynamic` type before the planner's late refusal.
 * The flow rule runs only where a dynamic value was lowered: in a function without one, no value can leave the
 * dynamic domain. (#7354 O1, O4) In a program that reads a catch binding, every function's throws are checked either
 * way: that catch, in whichever group, reads the payload as the dynamic value. Without one, no source code reads a
 * payload, so a throw the compiler synthesizes (a TDZ `ReferenceError`, a member-access TypeError) keeps its own, and
 * a catch that only binds or rethrows it still catches it: the realm and the source throw under one tag.
 */
function legalizeSourceDynamicValues(
  checker: ts.TypeChecker,
  policy: LanePolicy,
  declaration: ts.FunctionLikeDeclaration | readonly ts.Statement[],
  functions: readonly IrFunction[],
  provenance: SourceDynamicProvenance,
  sourceFiles: readonly ts.SourceFile[],
  globals: RealmGlobals,
  allocations: AllocSiteRegistry,
  program: LegalizationProgram,
  owners: RefusalOwners,
  converts: (call: ts.CallExpression | ts.NewExpression) => boolean,
): readonly IrFunction[] {
  const roots = "kind" in declaration ? [declaration] : declaration;
  if (!nativeDynamicLane(policy)) return functions;
  // (#7354 Str2) Number::toString has one binding on this lane, typed or dynamic (number-to-string-target.ts).
  const retargeted = functions.map(retargetNumberToString);
  const legalized = retargeted.map((fn) => legalizeOwnDynamicValues(fn, allocations, program, owners));
  legalized.forEach((fn) => refuseUnframedGenerator(fn, owners));
  if (program.catches) retargeted.forEach((fn) => ownedGap(fn, owners, () => refuseUnadmittedThrows(fn)));
  if (legalized.some((fn, index) => fn !== retargeted[index])) {
    const landingReturns = new Set<ts.SignatureDeclaration>();
    for (const fn of retargeted) {
      const owner = owners.declarationOf(fn.unitId);
      if (owner && ts.isFunctionLike(owner) && returnLands(checker, policy, fn, owner)) landingReturns.add(owner);
    }
    refuseImplicitDynamicFlows(checker, policy, roots, provenance, owners.aborted, globals, converts, landingReturns);
  }
  legalizeDynamicAllocations(legalized, allocations);
  return legalized;
}

/**
 * A value `fn` returns lands without a conversion the source wrote: its logical result (named before legalization
 * lowers the carrier to its physical representation) is the carrier, and no annotation other than `any` types it;
 * or (#8049) `owner` is a host-called declaration whose primitive signature presents a number, which converts the
 * returned value with ToNumber at that boundary.
 */
function returnLands(
  checker: ts.TypeChecker,
  policy: LanePolicy,
  fn: IrFunction,
  owner: ts.SignatureDeclaration,
): boolean {
  if (fn.resultTypes.length !== 1) return false;
  if (fn.resultTypes[0]?.kind === "dynamic") {
    const annotation = syntacticAnnotation(owner);
    return !annotation || annotatedAny(checker, annotation);
  }
  return (
    ts.isFunctionDeclaration(owner) &&
    !nativeContractLane(policy, owner) &&
    primitiveSignature(checker, owner)?.result === "number"
  );
}

/** A gap is the refusal of the function it was met in. */
function ownedGap<T>(fn: IrFunction, owners: RefusalOwners, step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (!(error instanceof DynamicValueGap)) throw error;
    throw ownRefusal(
      new IrUnsupportedError("type-resolution-unsupported", "build", error.message),
      owners.declarationOf(fn.unitId),
    );
  }
}

/** `fn`'s own operations on the dynamic value, legalized: a gap is its refusal, a run-time abort its site. */
function legalizeOwnDynamicValues(
  fn: IrFunction,
  allocations: AllocSiteRegistry,
  program: LegalizationProgram,
  owners: RefusalOwners,
): IrFunction {
  return ownedGap(fn, owners, () =>
    legalizeDynamicValues(fn, allocations, program, (reason, shared) => owners.abortSite(fn, reason, shared)),
  );
}

/** (#8125) A legalized generator body its native frame cannot hold is its owner's refusal (`unframedGeneratorBody`). */
function refuseUnframedGenerator(fn: IrFunction, owners: RefusalOwners): void {
  const unframed = fn.funcKind === "generator" ? unframedGeneratorBody(fn) : undefined;
  if (unframed)
    throw ownRefusal(
      new IrUnsupportedError("body-shape-rejected", "build", `${fn.name}: ${unframed}`),
      owners.declarationOf(fn.unitId),
    );
}
