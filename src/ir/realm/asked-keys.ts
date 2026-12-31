// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10220, #10221) Which keys a program asks objects for, where the compiler adds code of its own to it. */
import type { TypeOracle } from "../../checker/oracle.js";
import { keyValues, type NameKnowledge } from "../objects/key-values.js";
import type { AskedKeys } from "../program/prepared-contracts.js";
import { isPageLibrary } from "../../shared/contracts/page-abi.js";
import { isValueBridgeFile } from "../../shared/contracts/value-bridge-abi.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { knownNames } from "./builtin-global-binding.js";
import { computedReadKey } from "./realm-member-writes.js";

/**
 * `undefined` where the program's property operations say all: without files of the compiler, and beside exports, where
 * the element that the bridge asks for by its number counts as an unknown key. The page's library has no such operation.
 */
export function askedKeys(
  files: readonly ts.SourceFile[],
  oracle: Pick<TypeOracle, "staticJsTypeOf">,
  checker: ts.TypeChecker,
): AskedKeys | undefined {
  const own = files.filter(({ fileName }) => !isValueBridgeFile(fileName));
  if (own.length === files.length) return undefined;
  const names = handedKeys(own, oracle, () => knownNames(checker, own, files));
  if (names) return names;
  return files.some(({ fileName }) => isPageLibrary(fileName)) ? "any" : undefined;
}

/** Functions that ask an object for all of its own keys, or change each of its properties. */
const WALKS = new Set(["getOwnPropertyNames", "getOwnPropertySymbols", "freeze", "seal", "isFrozen", "isSealed"]);

/**
 * `realmMemberFacts` has the keys that reads may have in the whole program, the compiler's files included; this asks one
 * part of it, and for stores too. `Reflect.get` may be called with any key once it is a value. A key whose type is a
 * number names no built-in method. Where that type is wrong, a look-up of a method that the program doesn't hold stops
 * with an error that says so.
 *
 * Answers the texts that reach a key through a name or an operator, or nothing where a key may be any text.
 */
function handedKeys(
  files: readonly ts.SourceFile[],
  oracle: Pick<TypeOracle, "staticJsTypeOf">,
  names: () => NameKnowledge | undefined,
): readonly string[] | undefined {
  const keys: ts.Expression[] = [];
  // `computedReadKey` leaves out stores and `in`, which look for their key on the prototypes too.
  const keyOf = (node: ts.Node): ts.Expression | undefined => {
    if (ts.isElementAccessExpression(node)) return node.argumentExpression;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword)
      return ts.isPrivateIdentifier(node.left) ? undefined : node.left;
    return computedReadKey(node);
  };
  const asksAny = (node: ts.Node): boolean => {
    const key = keyOf(node);
    if (key && !ts.isStringLiteralLike(key) && oracle.staticJsTypeOf(key) !== "number") keys.push(key);
    return (
      ts.isWithStatement(node) ||
      ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && mayAskAnyKey(node)) ||
      ts.forEachChild(node, asksAny) === true
    );
  };
  if (files.some(asksAny)) return undefined;
  const handed = new Set<string>();
  const known = keys.length ? names() : undefined;
  for (const key of keys) {
    const values = keyValues(key, known);
    if (!values) return undefined;
    // A longer text than the evaluator keeps is longer than any name of a built-in.
    for (const value of values) if (typeof value === "string") handed.add(value);
  }
  return Object.freeze([...handed]);
}

/** Whether what `name` mentions may ask an object of any kind for keys that the program doesn't spell. */
function mayAskAnyKey(name: ts.Identifier | ts.StringLiteralLike): boolean {
  if (name.text === "Reflect") return true;
  const isStringify = name.text === "stringify";
  if (!isStringify && !WALKS.has(name.text)) return false;
  const call = name.parent.parent;
  if (!ts.isPropertyAccessExpression(name.parent) || !ts.isCallExpression(call) || call.expression !== name.parent)
    return true;
  if (call.arguments.some(ts.isSpreadElement)) return true;
  // A list of keys for `stringify`, which reads them; or the object that is walked.
  const argument = call.arguments[isStringify ? 1 : 0];
  const given = argument && skipOuterExpressions(argument);
  if (given === undefined) return false;
  return isStringify
    ? given.kind !== ts.SyntaxKind.NullKeyword && !ts.isFunctionLike(given)
    : !ts.isObjectLiteralExpression(given) && !ts.isArrayLiteralExpression(given);
}
