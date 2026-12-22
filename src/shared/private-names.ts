// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8385) Pure syntactic classifiers of the references to a class's private names (§6.2.12).
 */
import { ts } from "../ts-api.js";
import { privateMethods, type PrivateMethodDeclaration } from "./class-syntax.js";

/** A reference to a private name (`o.#x`, `#x in o`), not the name of the member that declares it. */
export const isPrivateNameReference = (node: ts.Node): node is ts.PrivateIdentifier =>
  ts.isPrivateIdentifier(node) && !ts.isClassElement(node.parent);

/** Whether `root` or a node under it refers to a private name. */
export const refersToPrivateName = (root: ts.Node): boolean =>
  isPrivateNameReference(root) || (ts.forEachChild(root, refersToPrivateName) ?? false);

/** The methods and accessors `name` refers to (a getter and a setter share one), of the innermost class that declares it. */
export function referencedPrivateMethods(name: ts.PrivateIdentifier): readonly PrivateMethodDeclaration[] {
  for (let node = ts.findAncestor(name, ts.isClassLike); node; node = ts.findAncestor(node.parent, ts.isClassLike)) {
    const declared = privateMethods(node).filter((member) => member.name.text === name.text);
    if (declared.length > 0) return declared;
  }
  return [];
}
