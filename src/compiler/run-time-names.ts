// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9366) Whether a program can obtain a built-in whose name its text does not spell, as `Math[name]` does. Such a
 * program needs every built-in of the realm.
 */
import { ts } from "../ts-api.js";

/** What reads a property by a key that is a value, or runs code the text does not hold. */
const READS_BY_VALUE: ReadonlySet<string> = new Set([
  "Function",
  "Reflect",
  "__lookupGetter__",
  "__lookupSetter__",
  "eval",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
]);

/**
 * A key typed as a number names an element. The realm's functions are not enumerable, so what copies or lists an
 * object's enumerable properties (`{ ...o }`, `Object.values`) obtains none of them.
 */
export function namesBuiltinsAtRunTime(sources: readonly ts.SourceFile[], checker: ts.TypeChecker): boolean {
  const isSpelled = (key: ts.Expression): boolean =>
    ts.isStringLiteralLike(key) ||
    (checker.getTypeAtLocation(key).flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.ESSymbolLike)) !== 0;
  const visit = (node: ts.Node): boolean => {
    if (ts.isWithStatement(node)) return true;
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && READS_BY_VALUE.has(node.text)) return true;
    if (ts.isElementAccessExpression(node) && !isSpelled(node.argumentExpression)) return true;
    if (ts.isComputedPropertyName(node) && !isSpelled(node.expression)) return true;
    return ts.forEachChild(node, visit) ?? false;
  };
  return sources.some(visit);
}
