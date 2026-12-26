// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9631) Whether no code of a program can hold the object `Math`, so that no store under any key reaches it. `Math` is
 * reachable by its own name and through the global object alone: unlike a constructor, no other object refers to it.
 *
 * - Its name stands only before a dot and the key of an own data property, which nothing there writes. Any other member
 *   may be an inherited function or accessor of the program, which gets `Math` as its `this`.
 * - No code holds the global object: neither by one of its names nor as the `this` of sloppy code.
 */
import { initialObjectStringKeys, MATH_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { isNonReferenceName, occurrenceIsWriteTarget, outermostParenthesized } from "../../shared/binding-writes.js";
import { ownThisBinder } from "../../shared/body-references-own-this.js";
import { GLOBAL_OBJECT_NAMES } from "../../shared/intrinsic-prototype-writes.js";
import { ts } from "../../ts-api.js";
import { realmGlobalMayHold } from "../program/builtin-prototype-keys.js";
import { globalFunctionThisBinder } from "./global-object-escape.js";

const OWN_KEYS: ReadonlySet<string> = new Set(initialObjectStringKeys(MATH_ID));

export const isMathUnreached = (sourceFiles: readonly ts.SourceFile[]): boolean => !sourceFiles.some(reachesMath);

function reachesMath(node: ts.Node): boolean {
  if (node.kind === ts.SyntaxKind.ThisKeyword) return mayBeGlobalObject(node);
  if (ts.isIdentifier(node) && !isNonReferenceName(node)) {
    if (node.text === "Math") return !readsOwnMember(node);
    if (GLOBAL_OBJECT_NAMES.has(node.text) && realmGlobalMayHold(node.text))
      return !ts.isTypeOfExpression(outermostParenthesized(node).parent);
  }
  return ts.forEachChild(node, reachesMath) === true;
}

const mayBeGlobalObject = (node: ts.Node): boolean =>
  ownThisBinder(node) === undefined || globalFunctionThisBinder(node) !== undefined;

function readsOwnMember(math: ts.Identifier): boolean {
  const member = outermostParenthesized(math).parent;
  return ts.isPropertyAccessExpression(member) && OWN_KEYS.has(member.name.text) && !occurrenceIsWriteTarget(member);
}
