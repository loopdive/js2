// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The whole-program source producer's unit contracts: each terminal unit's call signature (its callable carrier) and
 * its body's result (the semantic fulfillment), kept apart. Each unit kind with a body producer has its contract here:
 * a function declaration's, from its annotations, the checker, the propagated types and the dynamic lane; (#7840) a
 * class member's, the all-dynamic contract of a unit only the dispatcher calls (`classMemberContract`). Any other kind
 * has no body producer and refuses by name.
 */
import { ts } from "../../ts-api.js";
import { sourceBooleanAnyResult } from "../../frontend/boolean-return-boundary.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrUnitInventory } from "../../shared/contracts/ir-unit-inventory.js";
import type { IrDirectCallSignature } from "../ast-lowering-plans.js";
import { unwrapPromiseTypeNode } from "../async/async-static.js";
import { isAsyncFunction } from "../async/generator-selection.js";
import { classMemberContract, isClassMemberDeclaration, type ClassMemberDeclaration } from "../classes/class-values.js";
import { classInitializerContract, classInitializerOf } from "../classes/class-initializer-units.js";
import type { IrType } from "../core/types.js";
import { typeNodeToIr } from "../from-ast.js";
import { IrUnsupportedError } from "../outcomes.js";
import type { IrPlanningDiagnosticOwner, IrPlanningIdentityContext } from "../planning-identity.js";
import { preparedIrDataMismatch } from "../program/data.js";
import type { NativeAsyncSourceFamilies } from "./program-native-async-source.js";
import { sourceCallSignature } from "./program-source-direct-calls.js";
import { onPreparedDynamicLane } from "../functions/function-object-lowering.js";
import { buildIrUnitTypeMap, lowerTypeToIrType } from "../propagate.js";
import { checkerScalar, type ProgramDynamicContracts } from "../dynamic/source-dynamic-contracts.js";

type TerminalUnit = IrUnitInventory["terminalUnits"][number];

/** A unit's contract: its call signature and its body's result. */
interface UnitContract {
  readonly signature: IrDirectCallSignature;
  readonly bodyResult: IrType | null;
}

/** What a function declaration's contract is read from. */
interface FunctionContractInputs {
  readonly checker: ts.TypeChecker;
  readonly types: ReturnType<typeof buildIrUnitTypeMap>;
  readonly certifiedDelays: Pick<ReadonlyMap<IrUnitId, unknown>, "has">;
  readonly nativeFamily: NativeAsyncSourceFamilies | undefined;
  readonly dynamic: ProgramDynamicContracts;
}

function unsupported(detail: string): never {
  throw new IrUnsupportedError("type-resolution-unsupported", "build", detail);
}

/** Shared logical callable conversion; this does not issue a physical carrier. */
function checkerCallableType(checker: ts.TypeChecker, input: ts.Type, where: string): IrType | null {
  const active = new Set<ts.Type>();
  const convert = (type: ts.Type): IrType | null => {
    if ((type.flags & ts.TypeFlags.Void) !== 0) return null;
    if ((type.flags & ts.TypeFlags.NumberLike) !== 0) return { kind: "val", val: { kind: "f64" } };
    if ((type.flags & ts.TypeFlags.BooleanLike) !== 0) return { kind: "val", val: { kind: "i32", boolean: true } };
    if ((type.flags & ts.TypeFlags.StringLike) !== 0) return { kind: "string" };
    if (active.has(type)) unsupported(`callable annotation in ${where} has a recursive anonymous contract`);
    const signatures = checker.getSignaturesOfType(type, ts.SignatureKind.Call);
    if (signatures.length !== 1 || checker.getSignaturesOfType(type, ts.SignatureKind.Construct).length)
      unsupported(`callable annotation in ${where} requires one non-constructing call signature`);
    const signature = signatures[0]!;
    if (signature.typeParameters?.length || signature.thisParameter)
      unsupported(`callable annotation in ${where} has unsupported generic/this parameters`);
    active.add(type);
    try {
      const params = signature.parameters.map((symbol) => {
        const declaration = symbol.valueDeclaration;
        if (
          !declaration ||
          !ts.isParameter(declaration) ||
          !declaration.type ||
          declaration.dotDotDotToken ||
          declaration.questionToken ||
          declaration.initializer ||
          (symbol.flags & ts.SymbolFlags.Optional) !== 0
        )
          unsupported(`callable annotation in ${where} requires exact required parameter declarations`);
        const value = convert(checker.getTypeOfSymbolAtLocation(symbol, declaration));
        if (!value) unsupported(`callable annotation in ${where} cannot use a void parameter`);
        return value;
      });
      return {
        kind: "callable",
        signature: { params, returnType: convert(checker.getReturnTypeOfSignature(signature)) },
      };
    } finally {
      active.delete(type);
    }
  };
  return convert(input);
}

/** Checker-certified callable annotations; no physical carrier or provider is inferred. */
function checkerCallable(checker: ts.TypeChecker, node: ts.TypeNode, where: string): IrType | undefined {
  const declared = checker.getTypeFromTypeNode(node);
  if (!checker.getSignaturesOfType(declared, ts.SignatureKind.Call).length) return undefined;
  const result = checkerCallableType(checker, declared, where);
  const observed = checkerCallableType(checker, checker.getTypeAtLocation(node), where);
  if (!result || preparedIrDataMismatch(result, observed) !== undefined)
    unsupported(`callable annotation in ${where} disagrees with its checker contract`);
  return result;
}

/** Preserve a real inferred callable return instead of the scalar lattice's null fallback. */
function checkerInferredCallableResult(
  checker: ts.TypeChecker,
  declaration: ts.FunctionDeclaration,
  where: string,
): IrType | undefined {
  if (
    declaration.type ||
    !declaration.body ||
    declaration.asteriskToken ||
    declaration.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
  )
    return undefined;
  const signature = checker.getSignatureFromDeclaration(declaration);
  if (!signature) return undefined;
  const type = checker.getReturnTypeOfSignature(signature);
  const parts = type.isUnionOrIntersection() ? type.types : [type];
  if (!parts.some((part) => checker.getSignaturesOfType(part, ts.SignatureKind.Call).length)) return undefined;
  // (#9289) A built-in (`return Array;`, `return encodeURI;`) is the realm's object, not a callable of the program.
  const [called] = checker.getSignaturesOfType(type, ts.SignatureKind.Call);
  if (called?.declaration?.getSourceFile().isDeclarationFile) return undefined;
  if (type.isUnionOrIntersection()) unsupported(`inferred callable result in ${where} has an ambiguous contract`);
  const result = checkerCallableType(checker, type, where);
  if (result?.kind !== "callable") unsupported(`inferred callable result in ${where} lost its checker contract`);
  return result;
}

/** Keep callable carriers separate from semantic fulfillment signatures: each terminal unit's contract, by its kind. */
export function prepareSourceFunctionSignatures(
  checker: ts.TypeChecker,
  inventory: IrUnitInventory,
  identity: Pick<IrPlanningIdentityContext, "declarationByUnitId">,
  types: ReturnType<typeof buildIrUnitTypeMap>,
  certifiedDelays: Pick<ReadonlyMap<IrUnitId, unknown>, "has">,
  nativeFamily: NativeAsyncSourceFamilies | undefined,
  signatures: Map<IrUnitId, IrDirectCallSignature>,
  bodyResults: Map<IrUnitId, IrType | null>,
  dynamic: ProgramDynamicContracts,
  diagnostic: IrPlanningDiagnosticOwner,
): void {
  const inputs: FunctionContractInputs = { checker, types, certifiedDelays, nativeFamily, dynamic };
  for (const unit of inventory.terminalUnits) {
    diagnostic.active = unit.id;
    if (unit.kind === "module-init") continue;
    const declaration = identity.declarationByUnitId.get(unit.id);
    const initializer = classInitializerOf(identity, unit);
    const contract = initializer
      ? { signature: classInitializerContract(initializer), bodyResult: null }
      : declaration && isClassMemberDeclaration(declaration)
        ? classMemberUnitContract(declaration, inputs)
        : declaration && ts.isFunctionDeclaration(declaration) && declaration.body
          ? functionDeclarationContract(inputs, unit, declaration)
          : unsupported(`whole-program source producer has no body producer for ${unit.kind}`);
    bodyResults.set(unit.id, contract.bodyResult);
    signatures.set(unit.id, contract.signature);
  }
}

/** (#7840) A class member's: the all-dynamic contract, which only its trampoline calls with. */
function classMemberUnitContract(
  declaration: ClassMemberDeclaration,
  { dynamic }: FunctionContractInputs,
): UnitContract {
  const signature = classMemberContract(declaration, onPreparedDynamicLane(dynamic.resolver));
  return { signature, bodyResult: signature.returnType };
}

/** A function declaration's contract. */
function functionDeclarationContract(
  { checker, types, certifiedDelays, nativeFamily, dynamic }: FunctionContractInputs,
  unit: TerminalUnit,
  declaration: ts.FunctionDeclaration,
): UnitContract {
  const propagated = types.get(unit.id);
  const family = nativeFamily?.functions.get(unit.id);
  const isAsync = isAsyncFunction(declaration);
  const params =
    family?.params ??
    declaration.parameters.map(
      (param, index) =>
        dynamic.parameter(declaration, param) ??
        (param.type
          ? (checkerCallable(checker, param.type, unit.displayName) ?? typeNodeToIr(param.type, unit.displayName))
          : propagated?.params[index]
            ? lowerTypeToIrType(propagated.params[index]!)
            : checkerScalar(checker, param)),
    );
  if (params.some((type) => !type)) unsupported(`function ${unit.displayName} has an unresolved parameter contract`);
  const dynamicResult = dynamic.result(declaration);
  // (#8330) On the native lane an async declaration is a coroutine: an ordinary function that answers its promise.
  const typedAsync = isAsync && !dynamicResult;
  const returnNode = typedAsync ? unwrapPromiseTypeNode(declaration.type) : declaration.type;
  const result: IrType | null = certifiedDelays.has(unit.id)
    ? { kind: "extern", className: "Promise" }
    : family
      ? family.result
      : dynamicResult
        ? dynamicResult
        : returnNode?.kind === ts.SyntaxKind.VoidKeyword
          ? null
          : !typedAsync &&
              returnNode &&
              ts.isTypeReferenceNode(returnNode) &&
              ts.isIdentifier(returnNode.typeName) &&
              returnNode.typeName.text === "Promise"
            ? { kind: "val", val: { kind: "externref" } }
            : returnNode
              ? (sourceBooleanAnyResult(checker, declaration) ??
                checkerCallable(checker, returnNode, unit.displayName) ??
                typeNodeToIr(returnNode, unit.displayName))
              : (checkerInferredCallableResult(checker, declaration, unit.displayName) ??
                dynamic.propagatedResult(declaration, propagated && lowerTypeToIrType(propagated.returnType)));
  const funcKind = declaration.asteriskToken ? "generator" : typedAsync ? "async" : "regular";
  const signature = sourceCallSignature(checker, declaration, params as IrType[], result, funcKind, dynamic.resolver);
  return { signature, bodyResult: result };
}
