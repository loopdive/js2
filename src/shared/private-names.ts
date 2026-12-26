// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8385) Pure syntactic classifiers of the references to a class's private names (§6.2.12).
 */
import { ts } from "../ts-api.js";
import { isPrivateMethod } from "./class-syntax.js";

/** A reference to a private name (`o.#x`, `#x in o`), not the name of the member that declares it. */
export const isPrivateNameReference = (node: ts.Node): node is ts.PrivateIdentifier =>
  ts.isPrivateIdentifier(node) && !ts.isClassElement(node.parent);

export type PrivateAccess = ts.PropertyAccessExpression & { readonly name: ts.PrivateIdentifier };

export const isPrivateAccess = (node: ts.Node): node is PrivateAccess =>
  ts.isPropertyAccessExpression(node) && ts.isPrivateIdentifier(node.name);

/**
 * Whether the grammar has a private name where `node` is: after a `.`, as the left operand of `in` (§13.10) or as the
 * name of a class member, or in a TypeScript type query.
 */
export function isPrivateNamePosition(node: ts.PrivateIdentifier): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent))
    return parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.InKeyword;
  if (ts.isClassElement(parent)) return ts.isClassLike(parent.parent);
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
  return ts.isQualifiedName(parent);
}

/** Whether `test` accepts a reference to a private name in `root`. */
export const refersToPrivateName = (root: ts.Node, test: (name: ts.PrivateIdentifier) => boolean): boolean =>
  (isPrivateNameReference(root) && test(root)) ||
  (ts.forEachChild(root, (child) => refersToPrivateName(child, test)) ?? false);

/** What a private name refers to: the class that declares it and its members of that name, a getter and a setter two. */
export interface PrivateNameDeclaration {
  readonly declaringClass: ts.ClassLikeDeclaration;
  readonly members: readonly ts.ClassElement[];
}

/**
 * What `name` refers to: the innermost class around `place` that declares it, as a member of any kind; none in an
 * invalid program. `place` is the reference itself, or (#8949) the direct `eval` call whose text holds it.
 */
export function privateNameDeclaration(
  name: ts.PrivateIdentifier,
  place: ts.Node = name,
): PrivateNameDeclaration | undefined {
  const declares = (member: ts.ClassElement): boolean =>
    member.name !== undefined &&
    ts.isPrivateIdentifier(member.name) &&
    member.name.text === name.text &&
    (isPrivateMethod(member) || ts.isPropertyDeclaration(member));
  for (let node = ts.findAncestor(place, ts.isClassLike); node; node = ts.findAncestor(node.parent, ts.isClassLike)) {
    const members = node.members.filter(declares);
    if (members.length > 0) return { declaringClass: node, members };
  }
  return undefined;
}
