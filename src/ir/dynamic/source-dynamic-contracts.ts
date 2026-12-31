// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * Where the Prepared source producer admits TypeScript's `any` as the logical
 * dynamic value, and with which carrier.
 *
 * - Host async frames keep a JS value across `await` (identity transport,
 *   physically the host's `externref`).
 * - (#7354 D1) Internal synchronous functions on standalone take and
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
import type { SealedFacts } from "../classes/sealed-facts.js";
import { typedArrayStructs, type TypedArrayStructs } from "../classes/proven-typed-arrays.js";
import { arrayShapes } from "../classes/sealed-shapes.js";
import { objectCarriers, convertedStructs, type SealedIdentity, unitOfShared } from "../classes/sealed-units.js";
import type { ProgramObjectFacts } from "../classes/sealed-program.js";
import type { TypeOracle } from "../../checker/oracle.js";
import { byUnit } from "./number-functions.js";
import { spelledKeysOf } from "./guarded-keys.js";
import { forInPlanOf } from "./source-for-in-plans.js";
import { mayWalkPrimitive, stringLane } from "./string-lane.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import type { NamedFunction } from "../functions/calls-in-sight.js";
import { arrayTypes } from "./source-number-vectors.js";
import { knownClosureSignature } from "../functions/known-closures.js";
import { type DynamicImports, importingParts, NO_DYNAMIC_IMPORTS } from "../modules/dynamic-imports.js";
import type { ModuleExports } from "../modules/module-export-resolution.js";
import { countedArguments } from "../functions/counted-arguments.js";
import { primitiveRealmMethodCall } from "../functions/function-object-lowering.js";
import { knownClosureOf } from "../../shared/known-closures.js";
import { isPassedAsProven, isReturnedAsProven, isStoredAsProven } from "../../shared/passed-as-proven.js";
import { ts } from "../../ts-api.js";
import type { IrClosureSignature, IrType } from "../core/types.js";
import type { IrFunction, IrFuncRef } from "../core/nodes.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import { destructuredValue, isDecoratorCode, passedOn } from "./value-destinations.js";
import { sharedNamesOf } from "../objects/shared-names.js";
import { buildSharedPropertyReadBase } from "../objects/property-read-base-helper.js";
import { F64 } from "../program/dynamic-value-types.js";
import type { AbortAnswer } from "../program/dynamic-value-chains.js";
import { IrUnsupportedError } from "../outcomes.js";
import { ownRefusal, type AbortBodies } from "../control-flow/abort-bodies.js";
import { isAsyncFunction, isGeneratorDeclaration } from "../async/generator-selection.js";
import { unframedGeneratorBody } from "../async/async-linear-prepare.js";
import type { IrUnitId } from "../identity.js";
import {
  DynamicValueGap,
  legalizeDynamicValues,
  refuseUnadmittedThrows,
} from "../program/dynamic-value-legalization.js";
import { sourceBuiltinCalls } from "../program/dynamic-builtin-call.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { hasOnlyScalarOperations, legalizeDynamicAllocations } from "../program/dynamic-carrier-types.js";
import type { LibraryRole } from "../program/prepared-contracts.js";
import { copyInBlocks } from "../program/block-copy-loops.js";
import { guardNumberLoops } from "../program/guarded-number-loops.js";
import { iterateSingleValues } from "../passes/single-value-iterations.js";
import { retargetNumberToString } from "../program/number-to-string-target.js";
import { prepareConversionResolvers } from "../../frontend/builtins/prepare-number-conversion.js";
import { onlyRegExpPatterns } from "../regexp/regexp-pattern-operands.js";
import { heldRealmObject } from "../program/builtin-prototype-keys.js";
import { realmBuiltinOperand, type RealmGlobals } from "../realm/realm-static-call.js";
import { isAssignmentPatternPart } from "../bindings/assignment-patterns.js";
import { writesImmutableBinding } from "../bindings/const-binding-writes.js";
import {
  refuseReplacedGlobal,
  unboundProgramGlobal,
  type UnboundGlobalName,
  mayReadComputedKey,
  programGlobalNames,
  globalMemberValues,
  unchangedGlobalMember,
  isGlobalPropertyWrite,
} from "../realm/builtin-global-binding.js";
import {
  holdsFamily,
  iteratesByProtocol,
  type LegalizationProgram,
  type ProgramObjects,
} from "../program/dynamic-value-kinds.js";
import type { IrFunctionIdentity, IrSourceId } from "../../shared/contracts/ir-identity.js";
import { numberFormatRadixSupportDeclarations } from "../program/formatter-support.js";
import { resolvesToSourceBinding } from "../analysis/ast-scope.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";
import type { ValType } from "../../wasm/model/instructions.js";
import { functionBodyAlwaysTerminates, irFunctionBodyReturnsValue } from "../functions/function-body-shape.js";
import { someReturnedValue } from "../../shared/function-returns.js";
import {
  boundCodeStrictness,
  globalObjectPlan,
  programAbsences,
  programFacts,
  type ProgramFacts,
} from "./source-program-facts.js";
import {
  sourceDynamicProvenance,
  valueFacts,
  sourceFunctionCallee,
  type SourceDynamicProvenance,
} from "./source-dynamic-provenance.js";
import type { LocalDeclaration } from "./source-dynamic-locals.js";
import { remembered } from "./remembered-answers.js";
import { memberOwnersOf } from "./source-member-owners.js";
import { hasNoAnnotation, syntacticAnnotation } from "../functions/effective-type-annotations.js";
import { isObjectLiteralMethod, ownedByDescriptorLiteral } from "../objects/ordinary-object-closure-signatures.js";
import { isTopLevelStatementDeclaration, type RepeatedGlobals } from "../../shared/var-declaration-lists.js";
import {
  isPlainAssignmentTarget,
  skipOuterExpressions,
  storesRightOperand,
  stripParens,
} from "../../shared/binding-writes.js";
import { irDynamicDeleteHelperName } from "../../shared/contracts/dynamic-delete-helper.js";
import { varOfRealmGlobalRefusal } from "../realm/var-of-realm-global.js";
import { scriptFunctionProperties } from "../realm/script-function-properties.js";
import { excludedGlobalKey, scriptVarProperties } from "../realm/script-var-properties.js";
import {
  libraryFreezesBuiltIns,
  libraryGlobals,
  ownSources,
  partOf,
  programParts,
} from "../realm-library/program-parts.js";
import { globalKeyPlans, leavesRealmGlobals } from "../realm/declared-global-keys.js";
import { GLOBAL_FUNCTION_IDS } from "../../runtime/contracts/native-realm-catalog.js";
import { detachedGlobalFunctions } from "../realm/global-function-values.js";
import { valuelessGlobalVars } from "../realm/valueless-global-vars.js";
import { makesRealms } from "../realm/realm-entry.js";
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
import { homeSites, type HomeSite } from "../modules/site-homes.js";
import { scriptBlockFunctions } from "../functions/annexb-block-function-values.js";
import { endsExpectedArguments } from "../functions/parameter-entry-bindings.js";
import type { CodeStrictness } from "../from-ast.js";
import {
  freshWithStoreSources,
  functionSources,
  literalDynamicCodeCallees,
  NO_LITERAL_DYNAMIC_CODE,
  type LiteralDynamicCodeSites,
} from "../eval/literal-dynamic-code.js";
import { checkerOracleOf } from "../modules/module-bindings.js";
import { sourceComputedGlobalReads } from "../../shared/intrinsic-prototype-writes.js";
import {
  callsDetachedMethods,
  declarationsCalledByName,
  declarationsPassedByName,
  hasUndefinedReceiver,
  isCalledWithoutReceiver,
} from "../functions/receiverless-calls.js";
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
 * The families whose own conversion to a primitive may re-enter ToPrimitive, a cycle only a lifted call breaks:
 * Array.toString can call join, whose length and elements may themselves require it, (#8424) so may the source and flags
 * RegExp.toString and (#9176) the name and message Error.toString reads, and (#8363) JSON.stringify's serializer
 * re-enters itself for a nested container. (#8541) An object operation on a proxy has no in-place form. A program with one of them, or with the built-in caller, which calls
 * shared functions alone, needs an owner for those functions even without a startup initializer; others convert in place.
 */
const REENTRANT_CONVERSION_FAMILIES = ["array", "error", "regexp", "proxy", "json"] as const;
const needsSharedFunctions = ({ sitesOf }: DynamicImports, { held, costs }: ProgramFacts): boolean =>
  sitesOf.size > 0 ||
  REENTRANT_CONVERSION_FAMILIES.some((family) => holdsFamily({ objects: held, catches: costs.catches }, family));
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

/** (#8496) `programObjects`' `onlyRegExpPatterns`. */
const onlyRegExpPatternsOf =
  (checker: ts.TypeChecker, sourceFiles: readonly ts.SourceFile[], oracle: TypeOracle | undefined) => (): boolean =>
    onlyRegExpPatterns(sourceFiles, {
      constInitializerOf: (id) => (oracle ?? checkerOracleOf(checker)).constInitializerOf(id),
      mayReadComputedKey: mayReadComputedKey(checker, sourceFiles),
    });

/**
 * Whether `declaration`'s contracts are on the native lane, which is for functions no host calls: (#8330) an async
 * one's call answers its promise object ({@link keepsTypedAsyncContract} has contracts of its own). An `export` modifier (also
 * `export default`) leaves the lane, unless (#7833) the export is the declaration's function value or (#8050) the export
 * does not leave the program. A function exported by name (`export { f }`) keeps the native contract, and the
 * presentation's export join refuses it unless its export is its value, since its slots are not the host's.
 */
function nativeContractLane(policy: LanePolicy, declaration: ts.FunctionDeclaration | undefined): boolean {
  if (declaration && keepsTypedAsyncContract(policy, declaration)) return false;
  const hostCalled = declaration !== undefined && policy.hostCalled(declaration);
  return policy.target === "standalone" && !hostCalled;
}

/**
 * Whether `declaration` is an async function lowered over the values its types name (`async-from-ast.ts`), not a function
 * value whose call answers a promise object: one with a written result, on WasmGC. Linear memory has no typed async frames.
 */
export const keepsTypedAsyncContract = (policy: SourcePolicy, declaration: ts.FunctionDeclaration): boolean =>
  isAsyncFunction(declaration) && policy.backend === "wasmgc" && syntacticAnnotation(declaration) !== undefined;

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
  // (#8330, #9043) The call of an async declaration answers a promise and a generator's its generator object, whatever
  // the body returns.
  if (isAsyncFunction(declaration) || isGeneratorDeclaration(declaration)) return { kind: "dynamic" };
  const signature = checker.getSignatureFromDeclaration(declaration);
  if (!signature) return undefined;
  const result = checker.getReturnTypeOfSignature(signature);
  // The producer refuses a declaration without a body before it asks for a contract.
  const annotation = syntacticAnnotation(declaration);
  const dynamic = annotation
    ? annotatedAny(checker, annotation) && result === checker.getAnyType()
    : // (#9173) A generator's call answers its object, whatever its body returns.
      (declaration.asteriskToken !== undefined && irFunctionBodyReturnsValue(declaration.body!)) ||
      uncheckedResult(checker, declaration.body!, result, carries);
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

/** What a resolver answers of closures and their calls. */
const closureContracts = (
  policy: LanePolicy,
  costs: { readonly closuresBindReceivers: boolean; readonly closuresReadArgumentsEntry: boolean },
): Pick<
  ProgramDynamicContracts["resolver"],
  | "closuresBindReceivers"
  | "closuresReadArgumentsEntry"
  | "dynamicClosureSignature"
  | "isOnlyCalledDirectly"
  | "knownCallSignature"
> => ({
  closuresBindReceivers: () => costs.closuresBindReceivers,
  closuresReadArgumentsEntry: () => costs.closuresReadArgumentsEntry,
  isOnlyCalledDirectly: (fn) => knownClosureOf(fn) !== undefined,
  knownCallSignature: (call) => {
    const form = knownClosureOf(call);
    return form && knownClosureSignature(form);
  },
  dynamicClosureSignature: (expression) => sourceDynamicClosureSignature(policy, expression),
});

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
    hasNoAnnotation(expression) &&
    (expression.asteriskToken === undefined ||
      !ts.isFunctionDeclaration(expression) ||
      isFunctionLocalDeclaration(expression))
  );
}

/**
 * (#7354 Fa) A function expression or arrow whose parameters and result carry no TypeScript annotation is a function value
 * with P's all-dynamic signature on the native lane: every parameter and the result are the dynamic value. Its
 * callers include calls through values (`js.closure.call:N` passes and returns the carrier), so, as for an
 * unannotated declaration's parameters, no call site types it. (#7926) A parameter's default is evaluated in the body's
 * entry when its argument is undefined; the first one is the function's `length` (`defaultParamStart`). (#8383) A rest
 * parameter has a slot of its own and ends `length` too (`takeEntry`). A top-level generator declaration, a unit of its
 * own, has no such contract; (#8123) a generator expression, (#8124) a generator method, (#8491) a nested generator
 * declaration, (#8333) an async function and (#8386) an async generator have it (`generator-closures.ts`).
 * (#7354 O2) Object methods and accessors use the realm's receiver-aware dispatcher. They and function expressions in
 * descriptor literals follow the lane of their enclosing declaration. In an exported function they keep the checker's
 * signature ({@link ownedByDescriptorLiteral}).
 */
function sourceDynamicClosureSignature(
  policy: LanePolicy,
  expression: ts.FunctionLikeDeclaration,
): IrClosureSignature | undefined {
  const form = knownClosureOf(expression);
  if (form) return knownClosureSignature(form);
  if (!allDynamicClosure(policy, expression)) return undefined;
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

/** The lane has the native dynamic carrier (standalone). */
export function nativeDynamicLane(policy: SourcePolicy): boolean {
  return policy.target === "standalone";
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

const globalVarTests = (
  repeated: RepeatedGlobals,
  properties: ReturnType<typeof scriptVarProperties> | undefined,
): Pick<ProgramDynamicContracts, "repeatsGlobal" | "declaresGlobalProperty"> => ({
  repeatsGlobal: (node) => repeated.has(node) || properties?.libraryVars.has(node) === true,
  declaresGlobalProperty: (node) => properties?.owns(node) === true || repeated.has(node),
});

/** The program's direct calls of the built-in conversions. */
const programConversions = (
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  isPristineGlobal: (id: ts.Identifier) => boolean,
) =>
  prepareConversionResolvers(
    checker,
    sourceFiles,
    sourceFiles.flatMap((file) => [...file.statements]),
    isPristineGlobal,
  );

/** (#7354 H) The dynamic-value contracts of one program's sources, over its provenance. */
export interface ProgramDynamicContracts extends SourceDynamicProvenance {
  readonly conversions: ReturnType<typeof programConversions>;
  readonly sharedFunctionOwner?: IrUnitId;
  readonly evalGlobalNames: ReadonlySet<string>;
  readonly scriptVarProperties?: ReturnType<typeof scriptVarProperties>;
  /** (#8718) What a source's startup plan says of the global object's keys. */
  readonly globalKeyPlan: ReturnType<typeof globalKeyPlans>;
  /** Whether `node` is a `var` that repeats a global of the realm (#7672) or of a realm library (#8373). */
  readonly repeatsGlobal: (node: ts.Node) => boolean;
  /** Whether the binding of `node` is a property of the global object, so it has no storage of its own. */
  readonly declaresGlobalProperty: (node: ts.Node) => boolean;
  /** An implementation is needed only if a retained lowered function actually called it. */
  readonly propertyReadBase?: (functions: readonly IrFunction[]) => IrFunction | undefined;
  /** Match the selector by identity and keep its demand when rewriting the caller. */
  readonly readBaseDemand?: LegalizationProgram["propertyReadBase"];
  /** (#7354 F1b, #7840) The top-level declarations read as values (`function-declaration-values.ts`). */
  readonly declarationValues: readonly ValueDeclaration[];
  /** (#7372 2a) The script's Annex B block functions (`annexb-block-function-values.ts`). */
  readonly blockFunctions: readonly AnnexBBlockFunction[];
  /** The program's tagged templates and classes with a home (`site-homes.ts`). */
  readonly homeSites: readonly HomeSite[];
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
    readonly tableStorage?: TypedArrayStructs;
    readonly resolveDynamic?: () => ValType;
    readonly dynamicCarrierIsExternref?: () => boolean;
    readonly localNeedsDynamicCarrier?: (declaration: LocalDeclaration) => boolean;
    readonly localStoresOther?: SourceDynamicProvenance["localStoresOther"];
    readonly localHoldsLateNumbers?: SourceDynamicProvenance["localHoldsLateNumbers"];
    readonly vectorNumberStaysDynamic?: (expression: ts.Expression) => boolean;
    readonly withFallbackIsGlobalProperty?: (id: ts.Identifier, outer: ts.WithStatement) => boolean;
    readonly unboundGlobalName?: (node: ts.Identifier) => UnboundGlobalName | undefined;
    /** (#7354 Fa) The all-dynamic signature of an unannotated function expression, if the lane admits one. */
    readonly dynamicClosureSignature?: (expression: ts.FunctionLikeDeclaration) => Signature | undefined;
    /** (#9173) What `src/shared/known-closures.ts` holds of a call and of a closure. */
    readonly isOnlyCalledDirectly?: (expression: ts.Node) => boolean;
    readonly knownCallSignature?: (call: ts.CallExpression) => IrClosureSignature | undefined;
    /** (#7354 Fa) {@link staticFunctionValue}. */
    readonly staticFunctionValue?: (declaration: ts.VariableDeclaration) => boolean;
    /** (#7354 F1b) Closures are function objects (`function-object-lowering.ts`). */
    readonly createsFunctionObjects?: () => boolean;
    /** (#8004) The program creates a function value (`ProgramObjects.functions`): a call through a value has a dispatcher. */
    readonly createsFunctionValues?: () => boolean;
    /** (#9189) The program may change the [[Prototype]] of an object (`ProgramObjects.setsPrototypeOf`). */
    readonly changesPrototypes?: () => boolean;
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
    readonly holdsBigInts?: () => boolean;
    readonly mayBeBigInt?: (operand: ts.Expression) => boolean;
    readonly mayAnswerBigInt?: (left: ts.Expression, right: ts.Expression) => boolean;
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
     * (`callsBuiltinsThroughValues`), module-init installs the realm's built-in caller. Without one there is none.
     */
    readonly realmBuiltinCaller?: () => boolean;
    /** (#8071) The program holds the Promise family: module-init ends with the drain of the realm's job queue. */
    readonly realmJobs?: () => boolean;
    /**
     * (#7471) The helper a `delete` of a member calls: its enclosing code's strictness, the rule a dynamic PutValue's
     * failure follows (unknown code is strict, as there).
     */
    readonly dynamicDeleteSymbol?: (site: ts.DeleteExpression) => string;
    readonly spelledKeys?: (key: ts.Expression) => readonly string[];
    /** (#7471) A function-local object reaches a delete as the raw externref, which is the carrier's value. */
    readonly dynamicDeleteBoxesExternref?: () => boolean;
    /** (#7377) for-in over a dynamic receiver through the realm's key snapshot (`source-for-in-plans.ts`). */
    readonly dynamicForInPlan?: ReturnType<typeof forInPlanOf>;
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
    roots: ts.FunctionLikeDeclaration | readonly ts.Node[],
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
  /** (#8402) The source function a lowered function's body is written in: also a lifted one's (`sourceFunctionOf`). */
  readonly sourceOf: (unit: IrUnitId) => ts.Node | undefined;
  /** The function's body is the abort, or (#9021) the statement its throw: no rule reads what was never lowered. */
  readonly aborted: (node: ts.Node) => boolean;
  /**
   * (#7486) The program-wide id of a run-time abort site in `fn` with `reason`, where the build records them; (#7732)
   * `shared`: the program's one site with `reason`.
   */
  readonly abortSite: (fn: IrFunction, reason: string, shared?: boolean) => AbortAnswer | undefined;
}

export interface DynamicSourceInput {
  readonly checker: ts.TypeChecker;
  /** The oracle binding resolution asks; absent: the checker's. */
  readonly oracle?: TypeOracle;
  readonly policy: SourcePolicy;
  readonly libraryRole?: LibraryRole;
  readonly entrySource?: ts.SourceFile;
  /** (#7829) The entry's carrier exports (`exportCarrierProjection`); absent: none. */
  readonly exportCarrierProjection?: "standalone-native";
  readonly asyncFamilyProjection?: "disabled" | "standalone-native";
  readonly nativeStringOutputProjection?: "standalone-native";
  /** (#8853) `Function.prototype.toString` answers the NativeFunction text for every function. */
  readonly omitsFunctionSource?: boolean;
  /** (#9190) `CompileOptions.guardKeys`. */
  readonly guardsKeys?: boolean;
  /** (#9262) `CompileOptions.freezeBuiltIns`. */
  readonly freezesBuiltIns?: boolean;
  /** Explicit goal for the entry only. */
  readonly entrySourceGoal?: "script" | "module";
  readonly codeStrictness?: (node: ts.Node) => boolean;
  /** (#7354 U) What the code that cannot be lowered does (`IrProgramSourceInput.unlowerableBodies`). */
  readonly unlowerableBodies?: Pick<AbortBodies, "throwsErrors">;
  /** (#9157) The program runs as a command of its host. */
  readonly isCommand?: boolean;
  /** (#9257) The program returns to its host instead of waiting for a timer. */
  readonly yieldsToHost?: boolean;
  readonly inventoryOptions?: {
    readonly resolvedDependencies?: ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]>;
  };
}

/** Whether the program's unsupported code throws errors, and how it ends and waits. */
const failuresOf = ({ unlowerableBodies, isCommand, yieldsToHost }: DynamicSourceInput) => ({
  throwsErrors: unlowerableBodies?.throwsErrors,
  isCommand,
  yieldsToHost,
});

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
 * The built-ins a read of the global object may answer: (#8551) all where the program reads it by a key it does not
 * spell (`globalThis[name]`), and that object holds each built-in under its name: every property a Script's declarations
 * give it is known, and none is the realm's; (#8679) else those it spells beside the object, (#9345) and those it reads as
 * a member of it, which the program takes from the realm.
 */
const readableGlobalNames = (
  startupSources: readonly ts.SourceFile[],
  sourceFiles: readonly ts.SourceFile[],
  sourceGoal: SourceGoalPlan,
  vars: ReturnType<typeof scriptVarProperties> | undefined,
  { isPristineGlobal }: RealmGlobals,
  heldNames: ReadonlySet<string>,
): "all" | ReadonlySet<string> =>
  sourceFiles.some((file) => sourceComputedGlobalReads(file).some(isPristineGlobal)) &&
  (startupSources.every((file) => sourceGoal(file) === "module") ||
    (vars !== undefined && sourceGoal(vars.source) === "script" && leavesRealmGlobals(vars.source)))
    ? "all"
    : heldNames;

/** The global names the program's literal evals publish. */
const publishedNames = ({ publishingEvalSources }: LiteralDynamicCodeSites): ReadonlySet<string> =>
  new Set([...(publishingEvalSources?.values() ?? [])].flatMap((names) => [...names]));

/** Whether literal dynamic code makes a function value: a `Function` site, or an eval publishing a declaration. */
const makesLiteralCodeFunctions = (code: LiteralDynamicCodeSites): boolean =>
  functionSources(code).length > 0 ||
  [...(code.publishingEvalSources?.keys() ?? [])].some((file) => file.statements.some(ts.isFunctionDeclaration));

const takesDynamicValues = (checker: ts.TypeChecker, policy: LanePolicy, fn: ts.FunctionDeclaration): boolean =>
  fn.parameters.every((parameter) => sourceDynamicParameter(checker, policy, fn, parameter)?.kind === "dynamic");

/**
 * The declarations that have a function value, and (#8813) what `this` is where a call passes no receiver:
 * `undefinedReceiver`, for a declaration without a value, whether it is always `undefined`; `receivesGlobalObject`
 * whether some such call binds the global object.
 */
function declarationReceivers(
  { checker, codeStrictness }: DynamicSourceInput,
  policy: LanePolicy,
  {
    startupSources,
    beside,
    moduleExports,
    exportedAsValue,
    globalProperties,
    runsTopLevelCode,
    imports,
  }: {
    readonly startupSources: readonly ts.SourceFile[];
    /** The sources that share the Script's bindings. */
    readonly beside: readonly ts.SourceFile[];
    readonly moduleExports: ModuleExports;
    readonly exportedAsValue: (declaration: ts.FunctionDeclaration) => boolean;
    readonly globalProperties: ReadonlySet<ts.FunctionDeclaration>;
    readonly runsTopLevelCode: (file: ts.SourceFile) => boolean;
    readonly imports: DynamicImports;
  },
) {
  const functionObjects = createsFunctionObjects(policy);
  const ownStartup = ownSources(startupSources);
  const ownParts = importingParts(ownStartup, imports);
  // A Script's certified dynamic sources share its bindings.
  const naming = (part: readonly ts.SourceFile[]) =>
    part === ownStartup && !part.every(ts.isExternalModule) ? beside : part;
  // A named call matters only where the receiver can be observed. Share the survey with the global-object query.
  const callsByName = remembered((part: readonly ts.SourceFile[]) => declarationsCalledByName(checker, naming(part)));
  const isStrict = (code: ts.Node): boolean => codeStrictness?.(code) === true;
  const evaluated = new Set(imports.asyncGraph?.modules);
  const declarationValues = functionObjects
    ? [...ownParts, ...programParts(startupSources).slice(1)].flatMap((part) =>
        declarationsReadAsValues(checker, part, {
          calledByName: () => callsByName(part),
          moduleExports,
          isStrict,
          canHaveHome: (fn) => runsTopLevelCode(fn.getSourceFile()) && takesDynamicValues(checker, policy, fn),
          exportedAsValue,
          globalProperties,
          namespaces: imports.importable,
          evaluated,
        }),
      )
    : [];
  const homes = new Set<ts.Node>(declarationValues);
  const receiverless = remembered(
    (part: readonly ts.SourceFile[]) =>
      new Set([...callsByName(part), ...declarationsPassedByName(checker, naming(part))]),
  );
  let detachesMethods: boolean | undefined;
  return {
    declarationValues,
    undefinedReceiver: (code: ts.Node): boolean =>
      functionObjects && !homes.has(code) && hasUndefinedReceiver(code, isStrict(code)),
    receivesGlobalObject: (fn: ts.Node): boolean =>
      !isStrict(fn) &&
      ((detachesMethods ??= callsDetachedMethods(ownStartup)) ||
        ownParts.some((part) => isCalledWithoutReceiver(checker, receiverless(part), fn))),
  };
}

/** The shared function that a property read starts with, and the functions that call it. */
const sharedReadBase = (id: IrFunctionIdentity) => ({ ref: irUnitFuncRef(id), usedBy: new WeakSet<IrFunction>() });

interface ContractOptions {
  /** Analyze object flow only once the inventory has survived the check for idle initializers. */
  readonly analyzeObjects?: () => ProgramObjectFacts;
  readonly literalCode?: LiteralDynamicCodeSites;
  readonly imports?: DynamicImports;
  readonly numberFormatOwner: IrSourceId;
  readonly sharedFunctionInitializer?: IrUnitId;
  readonly sharedFunctionFallback?: IrUnitId;
  readonly identity: SealedIdentity;
  readonly propertyReadBase?: IrFunctionIdentity;
  /** (#9218) `LegalizationProgram.realmCode`. */
  readonly realmCode?: IrFuncRef;
  readonly moduleExports: ModuleExports;
}

/**
 * `allocations` is the producer's registry: (#7354 Fa) the legalization re-types the closure sites in it. `input` is
 * the producer's: its checker, policy and the compiler's answer to the strictness of a piece of code. (#7363 A3)
 * `startupSources` are the sources startup runs, every one but the literal dynamic-code sources (#7487). The answers
 * that need the program's only script to run first are asked over them: the script-var homes
 * (`irOwnedScriptVarHome`), the function declarations read as values, the Annex B block functions and the static
 * function values. Every other answer here reads the whole program, (#8373) a realm library's
 * code apart from the program's own where the two may differ (`programParts`). (#7487) `literalCode`: the program's literal
 * dynamic-code sites. A `Function` site makes a value of its source's declaration as a declaration read as a value
 * does; no site runs code the program does not hold, so none hides a global binding's write.
 * (#7350 B3e) `numberFormatOwner`: the source whose radix formatter Number.prototype.toString(radix) calls, the entry.
 * (#7777, #8455) `sharedFunctionInitializer` owns the program's shared functions; where no startup source has an
 * initializer, `sharedFunctionFallback` owns those a program cannot do without ({@link sharedFunctionOwners}).
 * (#8093) `moduleExports`: the program's export resolution, which
 * names the binding a namespace import's member reads. (#8894) `imports`: what the program's `import()` calls load.
 */
export function programDynamicContracts<Restart = never>(
  input: DynamicSourceInput,
  sourceFiles: readonly ts.SourceFile[],
  allocations: AllocSiteRegistry,
  startupSources: readonly ts.SourceFile[],
  {
    literalCode = NO_LITERAL_DYNAMIC_CODE,
    imports = NO_DYNAMIC_IMPORTS,
    numberFormatOwner,
    sharedFunctionInitializer,
    sharedFunctionFallback,
    identity,
    propertyReadBase,
    realmCode,
    moduleExports,
    analyzeObjects,
  }: ContractOptions,
  restart?: (homes: Pick<ProgramDynamicContracts, "declarationValues" | "homeSites">) => Restart | undefined,
): (ProgramDynamicContracts & { readonly sourceObjects: ProgramObjectFacts }) | Restart {
  const { checker, libraryRole } = input;
  // The lane asks this of an exported declaration at each of its contract queries: answer once per declaration.
  const exportedAsValue = remembered((fn: ts.FunctionDeclaration) => exportsAsValue(checker, fn, input));
  const policy: LanePolicy = { ...input.policy, hostCalled: hostCalledExports(input, moduleExports, exportedAsValue) };
  // (#7354 O2, O2b) What the source allows its objects: one answer every group asks.
  const functionObjects = createsFunctionObjects(policy);
  // (#8373) What only the program's own code answers is asked without the realm libraries.
  const own = ownSources(sourceFiles);
  const ownStartup = ownSources(startupSources);
  // (#8894) A module an `import()` runs has bindings of its own and reaches the Script's names through its global object.
  const beside = own.filter((source) => !imports.deferred.has(source));
  const blockFunctions = functionObjects ? scriptBlockFunctions(ownStartup) : [];
  const sourceGoal = planSourceGoal(input.entrySource ?? ownStartup[0], input.entrySourceGoal, ownStartup);
  // Every verified global eval text executes against the entry's global object. Only the
  // startup Script instantiates its properties; eval's own function activations stay separate.
  const freshStores = freshWithStoreSources(literalCode.evalCalls);
  const { entry, isScript, literalFunctions, scriptReceiverWrites, ownsGlobalObject } = globalObjectPlan(
    ownStartup,
    beside,
    sourceGoal,
    literalCode,
    nativeDynamicLane(policy),
  );
  const globalProperties: ReadonlySet<ts.FunctionDeclaration> =
    ownsGlobalObject && isScript && functionObjects ? scriptFunctionProperties(checker, entry, own) : new Set();
  const { declarationValues, undefinedReceiver, receivesGlobalObject } = declarationReceivers(input, policy, {
    startupSources,
    beside,
    moduleExports,
    exportedAsValue,
    globalProperties,
    runsTopLevelCode: (file) => identity.moduleInitUnitIdBySourceFile.has(file),
    imports,
  });
  const sites = functionObjects ? homeSites(checker, own, identity.moduleInitUnitIdBySourceFile) : [];
  const retry = restart?.({ declarationValues, homeSites: sites });
  if (retry !== undefined) return retry;
  const sourceObjects = analyzeObjects?.() ?? {};
  const { sealedFacts, tableMemory, objectMethods, keepsStringMethods, keepsConsoleMethods, needs } = sourceObjects;
  const repeatedGlobals: RepeatedGlobals = ownsGlobalObject && isScript ? valuelessGlobalVars(entry, own) : new Map();
  const wholeRuntime = libraryRole !== undefined;
  if (libraryRole) refuseReplacedGlobal(sourceFiles, libraryRole);
  const absent = programAbsences(
    checker,
    sourceFiles,
    sourceGoal,
    functionObjects,
    repeatedGlobals,
    objectMethods?.keys,
    // A selected string or async projection resolves console.log itself, including its argument checks.
    input.nativeStringOutputProjection || input.asyncFamilyProjection === "standalone-native"
      ? undefined
      : { keepsMethods: keepsConsoleMethods === true },
  );
  const { globals, isolatedSymbolBinding } = absent;
  const { isPristineGlobal } = globals;
  const globalNames = programGlobalNames(checker, sourceFiles, repeatedGlobals);
  const conversions = programConversions(checker, sourceFiles, isPristineGlobal);
  const topLevelThis = planTopLevelThis(sourceGoal, undefinedReceiver);
  const isScriptThis = (node: ts.Node) => topLevelThis(node) === "script";
  const literalCallees = literalDynamicCodeCallees(literalCode);
  const unchangedMember = unchangedGlobalMember(checker, sourceFiles, literalCallees, isScriptThis, isPristineGlobal);
  const heldNames = new Set([...globalNames.stored, ...globalMemberValues(sourceFiles, unchangedMember)]);
  const evalGlobalNames = publishedNames(literalCode);
  const propertyVars = ownsGlobalObject
    ? scriptVarProperties({
        checker,
        startup: ownStartup,
        sources: own,
        isScriptThis,
        globals,
        scriptReceiverWrites,
        sharesGlobalObject: wholeRuntime,
        scriptGoal: isScript,
        evalGlobalNames,
        libraryNames: libraryGlobals(sourceFiles),
        functions: globalProperties,
        // (#9143) The calls of a dynamic function are not followed: any may leave its receiver out, whoever holds it.
        receivesGlobalObject: (fn) => receivesGlobalObject(fn) || literalFunctions.has(fn.getSourceFile()),
        receivesObject: sealedFacts?.receivesObject ?? (() => false),
      })
    : undefined;
  const closureIsDynamic = closureContract(policy);
  const awaitsTyped = input.asyncFamilyProjection === "standalone-native";
  // (#8537) Asked while the program's facts are gathered: which callbacks are in place decides whether it creates functions.
  let proven: SourceDynamicProvenance | undefined;
  const provenanceOf = (holdsBigInts: boolean): SourceDynamicProvenance =>
    (proven ??= sourceDynamicProvenance(
      { ...input, sealedFacts, tableMemory, keepsStringMethods, awaitsTyped },
      sourceFiles,
      startupSources,
      { ...globals, preparedTypedConversionCall: conversions.preparedTypedConversionCall },
      nativeDynamicLane(policy),
      moduleExports,
      input.entrySource,
      (id) =>
        evalGlobalNames.has(id.text) ||
        propertyVars?.resolves(id) === true ||
        // (#9132) A built-in's name that code may replace is read off the global object, where it stands for that.
        (globalNames.live.has(id.text) && !resolvesToSourceBinding(id)),
      (declaration, carries) => sourceDynamicResult(checker, policy, declaration, carries) !== undefined,
      parameterContract(checker, policy),
      closureIsDynamic,
      holdsBigInts,
    ));
  const facts = programFacts({
    checker,
    sourceFiles,
    literalCode,
    absent,
    functionObjects,
    // (#8093) A `*default*` home holds an expression's value, no function object of the program's.
    holdsFunctionValues:
      declarationValues.some((declaration) => !ts.isExportAssignment(declaration)) ||
      blockFunctions.length > 0 ||
      (functionObjects && makesLiteralCodeFunctions(literalCode)),
    receiverFree: undefinedReceiver,
    topLevelThis,
    resolvesScriptVar: propertyVars?.resolves,
    lane: {
      codeStrictness: input.codeStrictness,
      generatorObjects: nativeDynamicLane(policy),
      ...stringLane(checker),
      storedGlobals: globalNames.stored,
      globalNames: readableGlobalNames(startupSources, sourceFiles, sourceGoal, propertyVars, globals, heldNames),
      inPlaceFunctions: (holdsBigInts) => provenanceOf(holdsBigInts || wholeRuntime).numberVectors.isInPlace,
      ...memberOwnersOf(checker),
      moduleNamespaces: declarationValues.some(ts.isSourceFile),
      ...failuresOf(input),
      needs,
      onlyRegExpPatterns: onlyRegExpPatternsOf(checker, sourceFiles, input.oracle),
    },
    wholeRuntime,
  });
  const { held: objects, costs } = facts;
  // (#8720) The realm's caller exists only where module-init installs it.
  const builtinCaller =
    costs.valueCallsReachBuiltins && startupSources.some((file) => identity.moduleInitUnitIdBySourceFile.has(file));
  const readBase = propertyReadBase && nativeDynamicLane(policy) ? sharedReadBase(propertyReadBase) : undefined;
  const codeStrictness = boundCodeStrictness(
    input.codeStrictness,
    functionObjects && objects.functions,
    undefinedReceiver,
  );
  const provenance = provenanceOf(objects.realmFamilies.has("bigint"));
  const sharedFunctionOwner =
    sharedFunctionInitializer ??
    (builtinCaller || needsSharedFunctions(imports, facts) ? sharedFunctionFallback : undefined);
  const sharedNames = sharedFunctionOwner && sharedNamesOf(sourceFiles);
  const scripts = ownStartup.filter((source) => sourceGoal(source) !== "module");
  const unbacked = propertyVars ? [] : libraryGlobals(sourceFiles);
  const refuseVarOfRealmGlobal = varOfRealmGlobalRefusal(scripts, own, repeatedGlobals, unbacked, globalNames);
  let program: LegalizationProgram | undefined;
  const legalizationProgram = (): LegalizationProgram =>
    (program ??= {
      objects,
      ...provenance.pristineRealm(),
      keepsOwnPropertyCalls: objectMethods?.ownPropertyCalls,
      catches: costs.catches,
      sharedBuiltinCaller: builtinCaller,
      sharedToPrimitive: sharedFunctionOwner !== undefined,
      observesNewTarget: costs.observesNewTarget,
      omitsFunctionSource: input.omitsFunctionSource,
      makesRealms: makesRealms(sourceFiles),
      realmCode,
      objectCarriers: nativeDynamicLane(policy) && !tableMemory ? objectCarriers(sealedFacts, identity) : undefined,
      convertedStructs: sealedFacts && convertedStructs(sealedFacts, identity),
      guardsKeys: input.guardsKeys,
      freezesBuiltIns: input.freezesBuiltIns || libraryFreezesBuiltIns(sourceFiles),
      // (#7350 B3e) The entry's radix formatter, for Number.prototype.toString(radix).
      numberFormatRadix: numberFormatRadixSupportDeclarations(numberFormatOwner).implementation.ref,
    });
  const sourceBuiltins = sourceBuiltinCalls(legalizationProgram);
  let sourceProgram: LegalizationProgram | undefined;
  const sourceLegalization = (): LegalizationProgram =>
    // The selector's demand is read off the source units' lowering, before a derived helper is legalized
    // (`legalizeDerived`): only this legalization may call it, or (#9600) a shared named access, which needs it.
    (sourceProgram ??= {
      ...legalizationProgram(),
      sourceBuiltins,
      sharedNames,
      ownDataGroups: true,
      ...(readBase ? { propertyReadBase: readBase } : {}),
    });
  const arrayType = arrayTypes(provenance.numberVectors);
  return {
    ...provenance,
    sourceObjects,
    conversions,
    sharedFunctionOwner,
    evalGlobalNames,
    bindingHomes: { ...provenance.bindingHomes, repeatedGlobals },
    scriptVarProperties: propertyVars,
    globalKeyPlan: globalKeyPlans(
      nativeDynamicLane(policy) ? startupSources : [],
      sourceGoal,
      propertyVars,
      { ...globalNames, ...detachedGlobalFunctions(checker, sourceFiles, literalCallees) },
      [...GLOBAL_FUNCTION_IDS.keys()].some(globals.replacesFunction),
    ),
    ...globalVarTests(repeatedGlobals, propertyVars),
    declarationValues,
    blockFunctions,
    homeSites: sites,
    codeStrictness,
    ambientThisMayBeGlobal: facts.absent.ambientThisMayBeGlobal,
    parameter: (declaration, place) => arrayType(place) ?? sourceDynamicParameter(checker, policy, declaration, place),
    resolver: nativeDynamicLane(policy)
      ? {
          resolveDynamic: () => ({ kind: "externref" }),
          dynamicCarrierIsExternref: () => true,
          ...valueFacts(provenance),
          withFallbackIsGlobalProperty: (id, outer) =>
            ((scriptReceiverWrites && id.getSourceFile() === entry) || freshStores.has(id.getSourceFile())) &&
            ownStartup.length === 1 &&
            !excludedGlobalKey(id.text) &&
            declaredOnlyByPropertyWrites(checker, id.text, outer),
          unboundGlobalName: unboundProgramGlobal(checker, sourceFiles, literalCallees),
          ...closureContracts(policy, costs),
          tableStorage: tableMemory && typedArrayStructs(arrayShapes(unitOfShared(identity))),
          staticFunctionValue: (declaration) =>
            !propertyVars?.owns(declaration) &&
            !costs.closuresBindReceivers &&
            staticFunctionValue(checker, policy, partOf(startupSources, declaration), declaration),
          dynamicCompoundMemberWrites: () => true,
          createsFunctionObjects: () => functionObjects,
          ...objectFacts(objects, checker),
          isPristineBuiltinGlobal: globals.isPristineGlobal,
          unchangedGlobalMember: unchangedMember,
          isolatedSymbolBinding,
          foldsBuiltinMember: globals.foldsBuiltinMember,
          closureCodeStrictness: codeStrictness,
          // (#8635) A library's initialization has installed one that knows every built-in.
          realmBuiltinCaller: () => builtinCaller && libraryRole !== "on-library",
          realmJobs: () => builtinCaller && objects.realmFamilies.has("promise"),
          dynamicDeleteSymbol: (site) => irDynamicDeleteHelperName(input.codeStrictness?.(site) !== false),
          dynamicDeleteBoxesExternref: () => true,
          ...(input.guardsKeys && { spelledKeys: spelledKeysOf(checker) }),
          topLevelThis,
        }
      : {},
    result: (declaration) =>
      arrayType(declaration as NamedFunction) ??
      sourceDynamicResult(checker, policy, declaration, provenance.carries) ??
      sourceBooleanResult(checker, policy, declaration),
    propagatedResult: (declaration, propagated) => propagatedResult(checker, policy, declaration, propagated),
    ...(readBase && propertyReadBase
      ? {
          readBaseDemand: readBase,
          propertyReadBase: (functions: readonly IrFunction[]) =>
            functions.some((fn) => readBase.usedBy.has(fn))
              ? buildSharedPropertyReadBase(propertyReadBase, allocations, { ...legalizationProgram(), catches: false })
              : undefined,
        }
      : {}),
    legalize: (roots, functions, owners, converts) => {
      if (!nativeDynamicLane(policy)) return functions;
      refuseVarOfRealmGlobal("kind" in roots ? roots : undefined, owners.aborted);
      return legalizeSourceDynamicValues(
        checker,
        policy,
        roots,
        functions,
        provenance,
        globals,
        allocations,
        sourceLegalization,
        owners,
        converts,
        sealedFacts,
      );
    },
    legalizeDerived: (fn, owners) => {
      const retargeted = retargetNumberToString(fn);
      const legalized = legalizeOwnDynamicValues(retargeted, allocations, legalizationProgram(), owners, provenance);
      legalizeDynamicAllocations([legalized], allocations);
      return legalized;
    },
  };
}

/** Whether the host calls a function: its module exports it, as `export function f() {}` or as `export { f }`. */
function hostCalledExports(
  input: DynamicSourceInput,
  modules: ModuleExports,
  exportedAsValue: (fn: ts.FunctionDeclaration) => boolean,
): NonNullable<LanePolicy["hostCalled"]> {
  const exportsOf = remembered(
    (source: ts.SourceFile) => new Set(modules.exportedNames(source).map((name) => modules.resolve(source, name))),
  );
  return (fn) => exportLeavesProgram(fn, input) && exportsOf(fn.getSourceFile()).has(fn) && !exportedAsValue(fn);
}

/** The resolver facts that the program's objects and the types of its receivers decide. */
const objectFacts = (objects: ProgramObjects, checker: ts.TypeChecker) =>
  ({
    createsFunctionValues: () => objects.functions,
    changesPrototypes: () => objects.setsPrototypeOf,
    iteratesByProtocol: () => iteratesByProtocol(objects),
    heldRealmObject: (name) => heldRealmObject(objects.realmFamilies, name),
    holdsBigInts: () => objects.realmFamilies.has("bigint"),
    dynamicForInPlan: forInPlanOf(
      (node) => mayWalkPrimitive(checker.getTypeAtLocation(node)),
      objects.realmFamilies.has("proxy"),
    ),
  }) satisfies ProgramDynamicContracts["resolver"];
/** Whether no declaration but writes of the global object's property binds `name` in the scope of `outer`. */
function declaredOnlyByPropertyWrites(checker: ts.TypeChecker, name: string, outer: ts.Node): boolean {
  const symbol = checker.resolveName(name, outer, ts.SymbolFlags.Value, false);
  return !symbol || (!!symbol.declarations?.length && symbol.declarations.every((d) => isGlobalPropertyWrite(d, name)));
}

/** {@link ProgramDynamicContracts.propagatedResult} */
function propagatedResult(
  checker: ts.TypeChecker,
  policy: LanePolicy,
  declaration: ts.FunctionDeclaration,
  propagated: IrType | null | undefined,
): IrType | null {
  if (propagated || !irFunctionBodyReturnsValue(declaration.body!)) return propagated ?? null;
  const result = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(declaration)!);
  // `return undefined;` is the void result a call reads as `undefined`.
  if (result.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) return null;
  // (#9289) An object of the realm the propagation has no type for (`return Math;`), (#9554) or a string that only the
  // flow knows (`const f = (n) => (n ? f(n - 1) : "e");`), or an object or `null` that a function value answers.
  const known = ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive | ts.TypeFlags.Null | ts.TypeFlags.String;
  if ((result.flags & known) !== 0 && nativeContractLane(policy, declaration)) return DYNAMIC;
  // (#9554) The flow follows a value further than the propagation: `const n = true + 1; const f = () => n;`.
  if ((result.flags & ts.TypeFlags.NumberLike) !== 0) return F64;
  throw new IrUnsupportedError(
    "type-resolution-unsupported",
    "build",
    `function ${functionName(declaration)} returns ${checker.typeToString(result)}, which has no Prepared result contract`,
  );
}

/**
 * (#8049) Whether a closure's signature is all dynamic: (#8369) a class member's is, whatever its defaults or annotations
 * say (`classMemberContract`).
 */
const closureContract =
  (policy: LanePolicy) =>
  (closure: ts.SignatureDeclaration | ts.JSDocSignature): boolean =>
    isClassMemberDeclaration(closure)
      ? nativeDynamicLane(policy)
      : allDynamicClosure(policy, closure as ts.FunctionLikeDeclaration);

/** Whether the calls of a function hand it a dynamic value for the parameter. */
const parameterContract =
  (checker: ts.TypeChecker, policy: LanePolicy) =>
  (declaration: ts.SignatureDeclaration, parameter: ts.ParameterDeclaration): boolean => {
    // (#9987) The flow may know more of what it holds than the form that all of its calls share.
    const form = knownClosureOf(declaration);
    if (form) return form.parameters[declaration.parameters.indexOf(parameter)] === "any";
    return ts.isFunctionDeclaration(declaration)
      ? sourceDynamicParameter(checker, policy, declaration, parameter)?.kind === "dynamic"
      : closureContract(policy)(declaration);
  };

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
  { carries, preparedOrdinaryPropertyRead, numberVectors }: SourceDynamicProvenance,
  runsNever: (node: ts.Node) => boolean,
  globals: RealmGlobals,
  converts: (call: ts.CallExpression | ts.NewExpression) => boolean,
  landsReturn: (fn: ts.Node) => boolean,
): void {
  const any = checker.getAnyType();
  // (#8696) A number returned under an assertion (`return 2 as any` from a `string` function). from-ast names that
  // mismatch in a store and an argument, but not in the return of a declaration.
  const returnsAssertedNumber = (node: ts.Node): node is ts.Expression => {
    if (!ts.isReturnStatement(node.parent) || !ts.isExpression(node)) return false;
    const value = skipOuterExpressions(node);
    return value !== node && (checker.getTypeAtLocation(value).flags & ts.TypeFlags.NumberLike) !== 0;
  };
  const oracle = checkerOracleOf(checker);
  // (#8886) The store into a typed array applies ToNumber.
  const isStoredIntoBuffer = ({ parent }: ts.Expression): boolean =>
    ts.isBinaryExpression(parent) &&
    ts.isElementAccessExpression(parent.left) &&
    isPlainAssignmentTarget(parent.left) &&
    numberVectors.buffers.memoryOf(parent.left.expression) !== undefined;
  const storesNothing = (e: ts.Node): boolean =>
    ts.isBinaryExpression(e) && ts.isIdentifier(e.left) && writesImmutableBinding(e.left);
  const visit = (node: ts.Node): void => {
    if (runsNever(node)) return;
    const { parent } = node;
    const converted =
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression !== node && converts(parent);
    const exempt = (e: ts.Expression) =>
      passedOn(e) ||
      converted ||
      ((ts.isCallExpression(e) || ts.isNewExpression(e)) && converts(e)) ||
      realmBuiltinOperand(e, globals) ||
      ts.isSpreadAssignment(parent) ||
      storesNothing(parent) ||
      isStoredIntoBuffer(e) ||
      isPassedAsProven(e, oracle) ||
      isReturnedAsProven(e) ||
      isStoredAsProven(e, oracle) ||
      isAssignmentPatternPart(e) ||
      // (#8668) The plan of the read types the function a getter returns.
      (ts.isPropertyAccessExpression(e) && preparedOrdinaryPropertyRead(e)?.resultType.kind === "callable");
    const dynamic = ts.isExpression(node) && !exempt(node) && carries(node);
    if (dynamic || returnsAssertedNumber(node)) {
      const contextual = checker.getContextualType(node) ?? inferredResult(checker, node);
      if (
        contextual !== undefined &&
        contextual !== any &&
        (dynamic || (contextual.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.BooleanLike)) !== 0) &&
        !landsInCarrier(node, checker, policy, carries, landsReturn)
      )
        throw ownRefusal(
          new IrUnsupportedError(
            "type-resolution-unsupported",
            "build",
            `a ${dynamic ? "dynamic value" : "number"} flows into ${checker.typeToString(contextual)} without a conversion (${ts.SyntaxKind[node.parent.kind]})`,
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
 * `value` lands where the dynamic value is held, whatever the checker types that place: stored by `=` or a logical
 * assignment into a binding that may hold it, an argument for a parameter whose contract is dynamic (the checker
 * types an unannotated parameter from its default), or such a parameter's default. A syntactically annotated binding, parameter or result never holds the
 * dynamic value, so the flow into it stays checked; (#7667) an unannotated binding's initializer and an unannotated
 * function's returned value generally have no contextual type, since no JSDoc tag is parsed on this lane.
 * For a return, use its lowered source signature to check where the value lands.
 */
function landsInCarrier(
  value: ts.Expression,
  checker: ts.TypeChecker,
  policy: LanePolicy,
  carries: Carries,
  landsReturn: (fn: ts.Node) => boolean,
) {
  const { parent } = value;
  if (ts.isBinaryExpression(parent))
    return parent.right === value && storesRightOperand(parent.operatorToken.kind) && carries(parent.left);
  // (#9161) A decorator is called on the carrier, whatever contract the checker gives it.
  if (destructuredValue(value) || ts.isDecorator(parent)) return true;
  // (#9119) A default has a contextual type where its function has one (`Object.assign((o = {}) => …, …)`).
  // (#9237) So has the initializer of a local whose type `checker/element-locals.ts` declares.
  if (ts.isParameter(parent) || ts.isVariableDeclaration(parent)) return carries(parent.name as ts.Identifier);
  if (ts.isReturnStatement(parent)) {
    const owner = ts.findAncestor(parent, ts.isFunctionLike);
    // (#8329) A member closure is no unit `landingReturns` could name: its contract's result is the carrier.
    return owner !== undefined && (landsReturn(owner) || isMemberClosure(owner));
  }
  // (#9670) A generator hands each value on in the carrier. The checker types the place from where the generator goes.
  if (ts.isYieldExpression(parent)) return true;
  // An arrow's concise body is its returned value.
  if (ts.isArrowFunction(parent)) return landsReturn(parent);
  if (carrierArgument(value, checker, carries)) return true;
  if (!ts.isCallExpression(parent) || parent.expression === value) return false;
  const access = parent.expression;
  if (ts.isPropertyAccessExpression(access) && primitiveRealmMethodCall(access, checker)) return true;
  const callee = sourceFunctionCallee(checker, parent);
  if (callee === undefined) return false;
  // Behind a literal spread the argument's place is not the parameter's.
  const parameter = callee.parameters[countedArguments(parent.arguments)?.indexOf(value) ?? -1];
  return parameter !== undefined && sourceDynamicParameter(checker, policy, callee, parameter)?.kind === "dynamic";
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
  declaration: ts.FunctionLikeDeclaration | readonly ts.Node[],
  functions: readonly IrFunction[],
  provenance: SourceDynamicProvenance,
  globals: RealmGlobals,
  allocations: AllocSiteRegistry,
  programOf: () => LegalizationProgram,
  owners: RefusalOwners,
  converts: (call: ts.CallExpression | ts.NewExpression) => boolean,
  sealedFacts: Pick<SealedFacts, "bodies"> | undefined,
): readonly IrFunction[] {
  const scalar = functions.every(hasOnlyScalarOperations);
  if (scalar && !preparedValidationEnabled()) return functions;
  const program = programOf();
  const roots = "kind" in declaration ? [declaration] : declaration;
  // (#7354 Str2) Number::toString has one binding on this lane, typed or dynamic (number-to-string-target.ts).
  const retargeted = functions.map(retargetNumberToString);
  const legalized = retargeted.map((fn) => legalizeOwnDynamicValues(fn, allocations, program, owners, provenance));
  legalized.forEach((fn) => refuseUnframedGenerator(fn, owners));
  if (program.catches) retargeted.forEach((fn) => ownedGap(fn, owners, () => refuseUnadmittedThrows(fn)));
  if (legalized.some((fn, index) => fn !== retargeted[index])) {
    const lowered = new Set<ts.Node>();
    const landingReturns = new Set<ts.Node>();
    const directBodies = new Set<ts.Node>([...(sealedFacts?.bodies.keys() ?? [])].map(({ fn }) => fn));
    for (const fn of retargeted) {
      const owner = owners.declarationOf(fn.unitId);
      if (!owner || !ts.isFunctionLike(owner)) continue;
      lowered.add(owner);
      if (returnLands(checker, policy, fn, owner, directBodies.has(owner))) landingReturns.add(owner);
    }
    // (#8477) No value flows in a declaration that only dead code would make.
    const runsNever = (node: ts.Node): boolean =>
      owners.aborted(node) ||
      (ts.isFunctionDeclaration(node) && isFunctionLocalDeclaration(node) && !lowered.has(node));
    // (#8537) The method that a callback in place answers takes a number, or converts the value to its truth.
    const landsReturn = (fn: ts.Node): boolean =>
      landingReturns.has(fn) || provenance.numberVectors.isInPlace(fn) || isDecoratorCode(fn);
    refuseImplicitDynamicFlows(checker, policy, roots, provenance, runsNever, globals, converts, landsReturn);
  }
  if (scalar && legalized.some((fn, i) => fn !== functions[i]))
    throw new Error("scalar source body changed during dynamic legalization");
  legalizeDynamicAllocations(legalized, allocations);
  return legalized;
}

/**
 * A value `fn` returns lands without a conversion the source wrote: its logical result (named before legalization
 * lowers the carrier to its physical representation) is the carrier, or (#9045) has the type that the facts of sealed
 * instances prove for a function that direct calls run, and no annotation other than `any` types it;
 * or (#8049) `owner` is a host-called declaration whose primitive signature presents a number, which converts the
 * returned value with ToNumber at that boundary.
 */
function returnLands(
  checker: ts.TypeChecker,
  policy: LanePolicy,
  fn: IrFunction,
  owner: ts.SignatureDeclaration,
  hasDirectBody: boolean,
): boolean {
  if (fn.resultTypes.length !== 1) return false;
  if (hasDirectBody || fn.resultTypes[0]?.kind === "dynamic") {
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
      owners.sourceOf(fn.unitId),
    );
  }
}

/** `fn`'s own operations on the dynamic value, legalized: a gap is its refusal, a run-time abort its site. */
function legalizeOwnDynamicValues(
  fn: IrFunction,
  allocations: AllocSiteRegistry,
  program: LegalizationProgram,
  owners: RefusalOwners,
  { isNumberFunction }: Pick<SourceDynamicProvenance, "isNumberFunction">,
): IrFunction {
  return ownedGap(fn, owners, () => {
    const copied = copyInBlocks(iterateSingleValues(fn, program), allocations, program);
    const guarded = guardNumberLoops(copied, allocations, {
      holdsTypedArrays: holdsFamily(program, "typedArray"),
      isNumberFunction: byUnit(isNumberFunction, owners),
    });
    return legalizeDynamicValues(guarded, allocations, program, (reason, shared) =>
      owners.abortSite(fn, reason, shared),
    );
  });
}

/** (#8125) A legalized generator body its native frame cannot hold is its owner's refusal (`unframedGeneratorBody`). */
function refuseUnframedGenerator(fn: IrFunction, owners: RefusalOwners): void {
  const unframed = fn.funcKind === "generator" ? unframedGeneratorBody(fn) : undefined;
  if (unframed)
    throw ownRefusal(
      new IrUnsupportedError("body-shape-rejected", "build", `${fn.name}: ${unframed}`),
      owners.sourceOf(fn.unitId),
    );
}
