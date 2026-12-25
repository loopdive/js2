// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8901) The syntax of `super`: its two forms, and the element whose [[HomeObject]] a use of it reads. */
import { forEachOwnScopeUse } from "../../shared/body-references-own-this.js";
import { isDefinitionPart } from "../../shared/class-syntax.js";
import { ts } from "../../ts-api.js";

/** `super.x` or `super[x]` (§13.3.7 SuperProperty). */
export type SuperProperty = (ts.PropertyAccessExpression | ts.ElementAccessExpression) & {
  readonly expression: ts.SuperExpression;
};

export const isSuperProperty = (node: ts.Node): node is SuperProperty =>
  (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
  node.expression.kind === ts.SyntaxKind.SuperKeyword;

/** `super(…)`. */
export const isSuperCall = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword;

/** An element whose code has a [[HomeObject]]: of an object literal, or of a class, its fields and static blocks too. */
type HomeElement =
  | ts.MethodDeclaration
  | ts.AccessorDeclaration
  | ts.ConstructorDeclaration
  | ts.PropertyDeclaration
  | ts.ClassStaticBlockDeclaration;

const isHomeElement = (node: ts.Node): node is HomeElement =>
  ts.isMethodDeclaration(node) ||
  ts.isAccessor(node) ||
  ts.isConstructorDeclaration(node) ||
  ts.isPropertyDeclaration(node) ||
  ts.isClassStaticBlockDeclaration(node);

/**
 * The element whose code `use` belongs to, through arrows; none in the text of an `eval`, which is a source of its own.
 * An element's computed name and (#9161) its decorators are code of the element around it.
 */
export function homeElement(use: ts.Node): HomeElement | undefined {
  for (let node = use; node.parent; node = node.parent) {
    const { parent } = node;
    if (isHomeElement(parent) && !isDefinitionPart(node)) return parent;
  }
  return undefined;
}

/** The first truthy answer of `visit` for the uses of `super` in the own scope of `code`, an arrow or a home element. */
export function forEachOwnSuper<T>(code: ts.Node, visit: (use: ts.Node) => T | undefined): T | undefined {
  if (!ts.isArrowFunction(code) && !isHomeElement(code)) return undefined;
  const roots = ts.isPropertyDeclaration(code)
    ? [code.initializer]
    : [...(ts.isClassStaticBlockDeclaration(code) ? [] : code.parameters), code.body];
  return forEachOwnScopeUse(
    roots.filter((root) => root !== undefined),
    (node) => isSuperProperty(node) || isSuperCall(node),
    visit,
  );
}

const propertyUses = new WeakMap<ts.Node, boolean>();

/** Whether the own scope of `code` has a `super` property, which reads its home. */
export function usesSuperProperty(code: ts.Node): boolean {
  const known = propertyUses.get(code);
  if (known !== undefined) return known;
  const uses = forEachOwnSuper(code, isSuperProperty) === true;
  propertyUses.set(code, uses);
  return uses;
}
