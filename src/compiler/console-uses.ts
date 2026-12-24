// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7172) What a program's own text does with `console`. A guarded warning (`if (console.warn) console.warn("old")`)
 * keeps the realm's console methods in the program, and with them their abort sites, yet prints no object.
 */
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
  const [first] = call.arguments;
  const formats = call.arguments.length > 1 && first !== undefined && first.getText().includes("%");
  return !formats && call.arguments.every((value) => isPrimitive(checker.getTypeAtLocation(value)));
}

/** `typeof v`, `!v`, `v && …`, `if (v)`, `v;`: the value itself goes nowhere. */
function isTested(value: ts.Expression): boolean {
  const { parent } = value;
  if (ts.isTypeOfExpression(parent) || ts.isPrefixUnaryExpression(parent)) return true;
  if (ts.isIfStatement(parent) || ts.isExpressionStatement(parent)) return parent.expression === value;
  if (!ts.isBinaryExpression(parent) || parent.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken)
    return false;
  return parent.left === value || isTested(parent);
}

const PRIMITIVE =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.VoidLike;

const isPrimitive = (type: ts.Type): boolean =>
  type.isUnion() ? type.types.every(isPrimitive) : (type.flags & PRIMITIVE) !== 0;
