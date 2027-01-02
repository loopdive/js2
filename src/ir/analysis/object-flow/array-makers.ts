// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115, #9848) The code that makes an array of `proven-arrays.ts`: a literal, `Array`, and `Array.from` with a
// length. The methods of another such array that make one are uses of that (`array-uses.ts`).
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { areFunctions, isNumberOrHole } from "./array-uses.js";
import type { KnownTypes } from "./known-types.js";
import { isNumber, type Known, type Type } from "./known.js";
import { namedBuiltIn, spelledBuiltIn } from "./only-built-in.js";

/** (#9848) `Array.from({ length }, element)`. */
export interface CountedArray {
  readonly length: ts.Expression;
  readonly element: ts.Expression | undefined;
}

/** What `node` spells of such a call. Whether it calls that function, the types say. */
export function countedArray(node: ts.Node): CountedArray | undefined {
  if (!api.isCallExpression(node) || !api.isPropertyAccessExpression(node.expression)) return undefined;
  if (api.isOptionalChain(node) || node.expression.name.text !== "from") return undefined;
  const [list, element, ...others] = node.arguments;
  if (!list || others.length > 0 || node.arguments.some(api.isSpreadElement)) return undefined;
  const literal = skipOuterExpressions(list);
  if (!api.isObjectLiteralExpression(literal) || literal.properties.length !== 1) return undefined;
  const [property] = literal.properties;
  if (!api.isPropertyAssignment(property!) || !api.isIdentifier(property.name)) return undefined;
  return property.name.text === "length" ? { length: property.initializer, element } : undefined;
}

/** (#10794) Whether `node` is spelled like an expression that makes an array, whatever its names stand for; `globalThis.Array(3)` is
 * not. */
export function mayMakeArray(node: ts.Node): boolean {
  if (api.isArrayLiteralExpression(node) || countedArray(node)) return true;
  if (!api.isCallOrNewExpression(node)) return false;
  return api.isIdentifier(node.expression) && node.expression.text === "Array";
}

/** Whether the expression makes a new array of the language, whose elements nothing else can have changed. */
export function isArrayMaker(node: ts.Node, known: KnownTypes, iteratesByIndex: boolean): boolean {
  if (api.isArrayLiteralExpression(node)) return iteratesByIndex || !node.elements.some(api.isSpreadElement);
  const counted = countedArray(node);
  if (counted) return iteratesByIndex && makesCounted(node as ts.CallExpression, counted, known);
  if (!api.isCallOrNewExpression(node)) return false;
  // One argument is the length, or the element undefined; several are the elements.
  const args = node.arguments ?? [];
  const isLength = (argument: ts.Expression): boolean =>
    !api.isSpreadElement(argument) && holdsOnly(known.expression(argument), isNumberOrHole);
  const isTaken = args.length > 1 ? !args.some(api.isSpreadElement) : args.every(isLength);
  return isTaken && namedBuiltIn(node.expression, known) === "Array";
}

/** Whether it can be `Array(3)`, whose elements are holes. */
export const hasOnlyLength = (at: ts.Node | string, known: KnownTypes): boolean =>
  typeof at !== "string" &&
  api.isCallOrNewExpression(at) &&
  at.arguments?.length === 1 &&
  namedBuiltIn(at.expression, known) === "Array";

function makesCounted(
  { expression }: ts.CallExpression,
  { length, element }: CountedArray,
  known: KnownTypes,
): boolean {
  return (
    spelledBuiltIn(expression, known) === "Array.from" &&
    holdsOnly(known.expression(length), isNumber) &&
    (!element || areFunctions(known.expression(element)))
  );
}

const holdsOnly = ({ types, open }: Known, isWanted: (type: Type) => boolean): boolean =>
  !open && [...types].every((type) => isWanted(type));
