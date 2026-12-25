// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9554) The primitive types that the object flow (`object-flow/known-types.ts`) finds in a JavaScript file, where the
 * compiler asked TypeScript's inference before (`checker/flow-checker.ts`).
 */
import type { FoundType, FoundTypes } from "../../shared/found-types.js";
import { ts } from "../../ts-api.js";
import { isNumber, isPrimitive, type Known, type Type } from "../analysis/object-flow/known.js";
import { type KnownTypes, knownTypes } from "../analysis/object-flow/known-types.js";
import { isFunction } from "../analysis/object-flow/source-index.js";

/** The flow over a file whose proven parameters are declared. `checker` answers what names mean. */
export const declaredFlow = (source: ts.SourceFile, checker: ts.TypeChecker, isScript?: boolean): KnownTypes =>
  knownTypes(source, checker, { proven: annotatedPrimitive, isScript });

export function foundTypes(flow: KnownTypes): FoundTypes {
  const ofBinding = (declaration: ts.VariableDeclaration | ts.ParameterDeclaration): Known =>
    flow.declared(declaration as Parameters<typeof flow.declared>[0]);
  // An element that is missing is `undefined` in every array; the users of an element ask for that themselves.
  const mayMiss = (node: ts.Expression): boolean => ts.isElementAccessExpression(node);
  const isVariable = (node: ts.Expression): boolean => {
    const declaration = ts.isIdentifier(node) ? flow.declarationOf(node) : undefined;
    return declaration !== undefined && startsWithValue(declaration);
  };
  /** The variable has an initializer that is not `undefined`. */
  const startsWithValue = (declaration: ts.Declaration): boolean =>
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer !== undefined &&
    !flow.expression(declaration.initializer).types.has("undefined");
  return {
    ofValue: (node) => oneType(flow.expression(node), mayMiss(node) || isVariable(node)),
    ofVariable: (declaration) => oneType(ofBinding(declaration), startsWithValue(declaration)),
    ofParameter: (declaration) => oneType(ofBinding(declaration), false),
    ofResult: (fn) => (isFunction(fn) ? oneType(flow.declared(fn), false) : undefined),
  };
}

/** The one primitive type of the value; `present`: apart from `undefined`. */
function oneType({ types, open }: Known, present: boolean): FoundType | undefined {
  if (open) return undefined;
  const found = new Set<Type>([...types].map((type) => (isNumber(type) ? "number" : type)));
  if (present && found.size > 1) found.delete("undefined");
  const [type, ...others] = found;
  return type !== undefined && others.length === 0 && isPrimitive(type) && type !== "symbol"
    ? (type as FoundType)
    : undefined;
}

/** The type of a parameter that the compiler proved for every call (`proven-types.ts`) and declared. */
function annotatedPrimitive(node: ts.Node): string | undefined {
  if (!ts.isParameter(node)) return undefined;
  if (node.type?.kind === ts.SyntaxKind.NumberKeyword) return "number";
  return node.type?.kind === ts.SyntaxKind.StringKeyword ? "string" : undefined;
}
