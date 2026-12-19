// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { TypeOracle } from "../../checker/oracle.js";
import { ts } from "../../ts-api.js";
import { inferEmptyArrayElementTypes, type EmptyArrayElementInference } from "../arrays/array-element-inference.js";

/** Element family of an array-typed expression the IR can scan. */
export type IrArrayElementFamily = "number" | "string" | "boolean";

const FLAG_FAMILIES: readonly (readonly [ts.TypeFlags, IrArrayElementFamily])[] = [
  [ts.TypeFlags.NumberLike, "number"],
  [ts.TypeFlags.StringLike, "string"],
  [ts.TypeFlags.BooleanLike, "boolean"],
];

function flagFamily(flags: ts.TypeFlags): IrArrayElementFamily | undefined {
  return FLAG_FAMILIES.find(([flag]) => (flags & flag) !== 0)?.[1];
}

function primitiveFamily(type: ts.Type): IrArrayElementFamily | undefined {
  const members = type.isUnion() ? type.types : [type];
  let family: IrArrayElementFamily | undefined;
  for (const member of members) {
    const flags = member.flags;
    const memberFamily = (flags & ts.TypeFlags.EnumLike) !== 0 ? undefined : flagFamily(flags);
    if (memberFamily === undefined || (family !== undefined && family !== memberFamily)) return undefined;
    family = memberFamily;
  }
  return family;
}

function isDenseArrayLiteral(node: ts.Node | undefined): boolean {
  return (
    node !== undefined &&
    ts.isArrayLiteralExpression(node) &&
    node.elements.length > 0 &&
    node.elements.every((element) => !ts.isSpreadElement(element) && !ts.isOmittedExpression(element))
  );
}

/**
 * A string or boolean vec is only scanned when the IR itself materialized it:
 * an array literal, or a `const` bound to one. A `string[]` that crosses a
 * call or a module boundary keeps its elements in the boxed externref carrier,
 * which this slice does not unbox, and a `boolean[]` from legacy has no proven
 * element carrier — so both are refused here rather than claimed and demoted at
 * build time.
 */
function isLiteralVec(node: ts.Expression, checker: ts.TypeChecker): boolean {
  if (isDenseArrayLiteral(node)) return true;
  if (!ts.isIdentifier(node)) return false;
  const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
  return (
    declaration !== undefined &&
    ts.isVariableDeclaration(declaration) &&
    ts.isVariableDeclarationList(declaration.parent) &&
    (declaration.parent.flags & ts.NodeFlags.Const) !== 0 &&
    isDenseArrayLiteral(declaration.initializer)
  );
}

type InferenceFunction = Parameters<typeof inferEmptyArrayElementTypes>[0];

function isInferenceFunction(node: ts.Node): node is InferenceFunction {
  return (
    (ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
    node.body !== undefined
  );
}

/**
 * (#7122) An identifier bound in this function to `[]` whose may-alias group
 * the empty-array inference closes as `string[]` — the exact proof from-ast
 * consults to allocate it as a vec of the string carrier, so the selector and
 * the lowering cannot disagree. Every store into such a vec is a `.push` of a
 * proven string (no holes, no coercion).
 */
function isInferredStringVec(
  node: ts.Expression,
  checker: ts.TypeChecker,
  oracle: TypeOracle,
  cache: WeakMap<InferenceFunction, EmptyArrayElementInference>,
): boolean {
  if (!ts.isIdentifier(node)) return false;
  const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer === undefined ||
    !ts.isArrayLiteralExpression(declaration.initializer) ||
    declaration.initializer.elements.length !== 0
  ) {
    return false;
  }
  let fn: ts.Node | undefined = declaration.parent;
  while (fn !== undefined && !isInferenceFunction(fn)) fn = fn.parent;
  if (fn === undefined) return false;
  let use: ts.Node | undefined = node.parent;
  while (use !== undefined && use !== fn && !isInferenceFunction(use)) use = use.parent;
  if (use !== fn) return false;
  let inference = cache.get(fn);
  if (inference === undefined) {
    inference = inferEmptyArrayElementTypes(fn, oracle);
    cache.set(fn, inference);
  }
  const result = inference.resultForLiteral(declaration.initializer);
  return result?.kind === "resolved" && result.elementKind === "string";
}

/**
 * Checker-backed element family of an expression whose type is a plain
 * `Array<T>` (not a tuple, not a union of arrays) with `T` entirely `number`,
 * entirely `string` or entirely `boolean` (the last two only for an
 * IR-materialized literal vec, see {@link isLiteralVec}, or — strings — an
 * empty literal the inference closes as `string[]`, see
 * {@link isInferredStringVec}).
 */
export function makeIrArrayElementFamilyClassifier(
  checker: ts.TypeChecker,
  oracle: TypeOracle,
): (expr: ts.Expression) => IrArrayElementFamily | undefined {
  const inferenceCache = new WeakMap<InferenceFunction, EmptyArrayElementInference>();
  return (expr) => {
    try {
      let node: ts.Expression = expr;
      while (ts.isParenthesizedExpression(node)) node = node.expression;
      if (isInferredStringVec(node, checker, oracle, inferenceCache)) return "string";
      const type = checker.getTypeAtLocation(node);
      if (!checker.isArrayType(type)) return undefined;
      const element = checker.getTypeArguments(type as ts.TypeReference)[0];
      const family = element === undefined ? undefined : primitiveFamily(element);
      return family !== "number" && !isLiteralVec(node, checker) ? undefined : family;
    } catch {
      return undefined;
    }
  };
}
