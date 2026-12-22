// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8496) Which operands of the String methods that construct a RegExp from an argument that is none (§22.1.3.13,
 * .19) are RegExps the source spells. Only a program with another operand needs the run-time pattern compiler there.
 */
import { stripParens } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

/** The String methods that construct a RegExp from an argument that is none. */
export const REGEXP_STRING_METHODS: ReadonlySet<string> = new Set(["match", "search"]);

/** The initializer of the `const` an identifier names, `undefined` for any other binding (`TypeOracle`). */
export type ConstInitializerOf = (id: ts.Identifier) => ts.Expression | undefined;

/** Whether `operand` is a RegExp literal, or a `const` that holds one: its read before the literal's throws. */
function isRegExpOperand(operand: ts.Expression | undefined, constInitializerOf: ConstInitializerOf): boolean {
  if (operand === undefined) return false;
  const value = stripParens(operand);
  const literal = ts.isIdentifier(value) ? constInitializerOf(value) : value;
  return literal !== undefined && ts.isRegularExpressionLiteral(stripParens(literal));
}

/** Whether `node` names a member: the `m` of `x.m`, of a binding pattern, or a string that may be a computed key. */
const namesMember = (node: ts.Node): boolean =>
  ts.isStringLiteralLike(node) ||
  (ts.isIdentifier(node) &&
    (ts.isBindingElement(node.parent) || (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)));

/**
 * Whether the program reaches {@link REGEXP_STRING_METHODS} only as calls `s.match(re)` whose first argument is a
 * RegExp ({@link isRegExpOperand}). Any other use of their names may hand them another pattern.
 */
export function onlyRegExpPatterns(
  sourceFiles: readonly ts.SourceFile[],
  constInitializerOf: ConstInitializerOf,
): boolean {
  const givesRegExp = (name: ts.Node): boolean => {
    const site = name.parent.parent;
    return (
      ts.isCallExpression(site) &&
      site.expression === name.parent &&
      isRegExpOperand(site.arguments[0], constInitializerOf)
    );
  };
  const admitted = (node: ts.Node): boolean =>
    !(
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      REGEXP_STRING_METHODS.has(node.text) &&
      namesMember(node) &&
      !givesRegExp(node)
    ) && !ts.forEachChild(node, (child) => !admitted(child));
  return sourceFiles.every(admitted);
}
