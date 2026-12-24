// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8947) Which function's [[HomeObject]] (§10.2.7 MakeMethod) a `super` property reference reads: pure syntax, asked
 * by the class record (`class-record.ts`), the captures and the lowering of super references (`literal-super.ts`).
 */
import { ts } from "../ts-api.js";
import { forEachOwnScopeUse, isReceiverBindingFunction } from "./body-references-own-this.js";

/** Per node, dropped with its program: a class's record asks once for each of its members' contracts. */
const cache = new WeakMap<ts.Node, boolean>();

const isSuperProperty = (node: ts.Node): boolean =>
  node.kind === ts.SyntaxKind.SuperKeyword &&
  (ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) &&
  node.parent.expression === node;

const isHomeMethod = (fn: ts.Node): fn is ts.MethodDeclaration | ts.AccessorDeclaration | ts.ConstructorDeclaration =>
  ((ts.isMethodDeclaration(fn) || ts.isAccessor(fn)) &&
    (ts.isObjectLiteralExpression(fn.parent) || ts.isClassLike(fn.parent))) ||
  ts.isConstructorDeclaration(fn);

/**
 * Whether `fn`'s own code holds a super property reference: a method's, accessor's or constructor's, whose
 * [[HomeObject]] it reads, or an arrow's, which inherits its function's. A nested method has its own home, except in
 * computed names.
 */
export function usesHomeObject(fn: ts.Node): boolean {
  if (!ts.isArrowFunction(fn) && !isHomeMethod(fn)) return false;
  let uses = cache.get(fn);
  if (uses === undefined) {
    uses = !!fn.body && forEachOwnScopeUse([...fn.parameters, fn.body], isSuperProperty, () => true) === true;
    cache.set(fn, uses);
  }
  return uses;
}

/**
 * The function whose [[HomeObject]] a `super` in `node` reads: the nearest one around it that binds its own `this`
 * (§9.1.1.3), a computed name being the code around its function's.
 */
export function homeOwner(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent)
    if (isReceiverBindingFunction(parent) && parent.name !== child) return parent;
  return undefined;
}

/** The class whose record holds the home of `owner`, a class member. */
export const homeClass = (owner: ts.Node | undefined): ts.ClassLikeDeclaration | undefined =>
  owner && isHomeMethod(owner) && ts.isClassLike(owner.parent) ? owner.parent : undefined;
