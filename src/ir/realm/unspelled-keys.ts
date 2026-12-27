// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10220) Whether a program asks objects for a key that its text does not spell, which may name any built-in member. */
import type { TypeOracle } from "../../checker/oracle.js";
import { keyValues } from "../objects/key-values.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { computedReadKey } from "./realm-member-writes.js";

/**
 * `realmMemberFacts` has the keys that reads may have in the whole program, the compiler's files included; this asks one
 * part of it, and for stores too. `Reflect.get` may be called with any key once it is a value. A key whose type is a
 * number names no built-in method. Where that type is wrong, a look-up of a method that the program doesn't hold stops
 * with an error that says so.
 */
export function asksUnspelledKey(files: readonly ts.SourceFile[], oracle: Pick<TypeOracle, "staticJsTypeOf">): boolean {
  // `computedReadKey` leaves out stores, which look for their key on the prototypes too.
  const keyOf = (node: ts.Node): ts.Expression | undefined =>
    ts.isElementAccessExpression(node) ? node.argumentExpression : computedReadKey(node);
  const isUnspelled = (key: ts.Expression | undefined): boolean =>
    key !== undefined && keyValues(key) === undefined && oracle.staticJsTypeOf(key) !== "number";
  const asks = (node: ts.Node): boolean =>
    ts.isWithStatement(node) ||
    isUnspelled(keyOf(node)) ||
    ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      (node.text === "Reflect" || (node.text === "stringify" && mayListKeys(node)))) ||
    ts.forEachChild(node, asks) === true;
  return files.some(asks);
}

/** Whether a mention of `JSON.stringify` may give it a list of keys, which it then reads. */
function mayListKeys(name: ts.Node): boolean {
  const call = name.parent.parent;
  if (!ts.isPropertyAccessExpression(name.parent) || !ts.isCallExpression(call) || call.expression !== name.parent)
    return true;
  if (call.arguments.some(ts.isSpreadElement)) return true;
  const replacer = call.arguments[1] && skipOuterExpressions(call.arguments[1]);
  return replacer !== undefined && replacer.kind !== ts.SyntaxKind.NullKeyword && !ts.isFunctionLike(replacer);
}
