// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7172) What a program's own text does with `console`. A guarded warning (`if (console.warn) console.warn("old")`)
 * keeps the realm's console methods in the program, and with them their abort sites, yet prints no object.
 */
import { EQUALITY_OPERATORS } from "../shared/ambient-intrinsics.js";
import { CONSOLE_METHOD_NAMES } from "../shared/contracts/console-output.js";
import { ts } from "../ts-api.js";

/**
 * Whether `sources` do more with `console` than test it or print values of primitive types through it. A type is no
 * proof (`JSON.parse(text) as number`): a program that breaks it keeps the realm's abort, and never prints wrong text.
 */
export function mayPrintObjects(sources: readonly ts.SourceFile[], checker: ts.TypeChecker): boolean {
  const mayPrint = (node: ts.Node): boolean =>
    namesConsole(node) ? !printsPrimitives(node, checker) : (ts.forEachChild(node, mayPrint) ?? false);
  return sources.some(mayPrint);
}

/** Whether `sources` hold a console call with an argument that is an object to the checker. */
export function printObjects(sources: readonly ts.SourceFile[], checker: ts.TypeChecker): boolean {
  const isObject = (value: ts.Expression): boolean =>
    (checker.getTypeAtLocation(value).flags & ts.TypeFlags.Object) !== 0;
  const prints = (node: ts.Node): boolean =>
    (ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      namesConsole(node.expression.expression) &&
      node.arguments.some(isObject)) ||
    (ts.forEachChild(node, prints) ?? false);
  return sources.some(prints);
}

/** `console`, and the key of `globalThis["console"]`. */
const namesConsole = (node: ts.Node): node is ts.Identifier | ts.StringLiteralLike =>
  (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === "console";

function printsPrimitives(name: ts.Expression, checker: ts.TypeChecker): boolean {
  if (isTested(name)) return true;
  const method = name.parent;
  if (!ts.isPropertyAccessExpression(method) || method.expression !== name) return false;
  if (!CONSOLE_METHOD_NAMES.has(method.name.text) || isTested(method)) return true;
  const call = method.parent;
  if (!ts.isCallExpression(call) || call.expression !== method) return false;
  const [first, ...rest] = call.arguments;
  if (first === undefined) return true;
  const formats = rest.length > 0 && isFormat(checker.getTypeAtLocation(first));
  return !formats && call.arguments.every((value) => isPrimitive(value, checker));
}

/** Whether a string of this type is known to hold a directive. */
const isFormat = (type: ts.Type): boolean =>
  type.isUnion() ? type.types.some(isFormat) : type.isStringLiteral() && type.value.includes("%");

/** `typeof v`, `!v`, `v && …`, `v === w`, `if (v)`, `v;`: the value itself goes nowhere. */
export function isTested(value: ts.Expression): boolean {
  const { parent } = value;
  if (ts.isTypeOfExpression(parent) || ts.isPrefixUnaryExpression(parent)) return true;
  if (ts.isIfStatement(parent) || ts.isExpressionStatement(parent)) return parent.expression === value;
  if (!ts.isBinaryExpression(parent)) return false;
  const operator = parent.operatorToken.kind;
  if (EQUALITY_OPERATORS.has(operator)) return true;
  return operator === ts.SyntaxKind.AmpersandAmpersandToken && (parent.left === value || isTested(parent));
}

const PRIMITIVE =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.ESSymbolLike;
const ABSENT = ts.TypeFlags.Null | ts.TypeFlags.VoidLike;

/** A variable that is only `null` or `undefined` to the checker gets its object where the checker does not look. */
function isPrimitive(value: ts.Expression, checker: ts.TypeChecker): boolean {
  if (value.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isSpreadElement(value)) return false;
  const type = checker.getTypeAtLocation(value);
  const members = type.isUnion() ? type.types : [type];
  return members.every(({ flags }) => flags & (PRIMITIVE | ABSENT)) && members.some(({ flags }) => flags & PRIMITIVE);
}
