// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9545) Which legacy statics of %RegExp% (`RegExp.$1`, `RegExp.input`, …) the source of a program can reach. */
import { REGEXP_LEGACY_NAMES, REGEXP_LEGACY_SETTABLE } from "../../runtime/contracts/realm-regexp-legacy.js";
import { ts } from "../../ts-api.js";
import { takenKey } from "./inherited-member-reads.js";

export function regexpLegacySurvey() {
  const names = new Set<string>();
  const namesOfThis = new Set<string>();
  let reachesRegExp = false;
  let spellsConstructor = false;
  let readsByKey = false;
  let extendsRegExp = false;
  return {
    /** A name or a text in the source. */
    note(node: ts.Identifier | ts.StringLiteralLike): void {
      if (spellsRegExpLegacyName(node)) (isMemberOfThis(node) ? namesOfThis : names).add(node.text);
      reachesRegExp ||= mayReachRegExp(node);
      spellsConstructor ||= node.text === "constructor";
      if (node.text !== "RegExp") return;
      readsByKey ||= mayComputeMemberOf(node);
      extendsRegExp ||= ts.isExpressionWithTypeArguments(node.parent);
    },
    /**
     * The names, where the program can reach %RegExp% itself. A store of `input` runs its setter in the program's caller of
     * built-ins. (#9445) A name read of `this` alone counts only beside a place that hands %RegExp% on, not beside a text
     * that says `constructor`: each match of a program that holds one is remembered, and with it the memory of the host's
     * call, which a parser with a field `input` would pay for.
     */
    hold(families: ReadonlySet<string>, methodValues: Set<string>, computedRead: boolean): ReadonlySet<string> {
      if (!(reachesRegExp || spellsConstructor) || !families.has("regexp")) return new Set();
      if (reachesRegExp) for (const name of namesOfThis) names.add(name);
      const held = readsByKey || (extendsRegExp && computedRead) ? REGEXP_LEGACY_NAMES : names;
      for (const name of REGEXP_LEGACY_SETTABLE) if (held.has(name)) methodValues.add(name);
      return held;
    },
  };
}

/** (#9545) Whether `node` spells a legacy static of %RegExp% as a member's name or as a text. */
const spellsRegExpLegacyName = (node: ts.Identifier | ts.StringLiteralLike): boolean =>
  REGEXP_LEGACY_NAMES.has(node.text) &&
  (!ts.isIdentifier(node) ||
    (ts.isPropertyAccessExpression(node.parent) ? node.parent.name === node : takenKey(node.parent) === node.text));

/**
 * (#9545) Whether a key the program computes may name a member of `node`: `node[key]`, (#9735) `Reflect.get(node, key)`
 * and `Object.getOwnPropertyDescriptor(node, key)`.
 */
const mayComputeMemberOf = (node: ts.Node): boolean => {
  const user = node.parent;
  const key = ts.isElementAccessExpression(user)
    ? user.argumentExpression
    : ts.isCallExpression(user) && user.arguments[0] === node && isKeyedCall(user)
      ? user.arguments[1]
      : undefined;
  return key !== undefined && key !== node && !ts.isStringLiteralLike(key);
};
/** A call of `Object` or `Reflect` that answers the member its second argument names. */
const isKeyedCall = ({ expression }: ts.CallExpression): boolean =>
  ts.isPropertyAccessExpression(expression) && ["getOwnPropertyDescriptor", "get"].includes(expression.name.text);

const isMemberOfThis = ({ parent }: ts.Node): boolean =>
  (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
  parent.expression.kind === ts.SyntaxKind.ThisKeyword;

/**
 * (#9545) Whether `node` can hand %RegExp% on: it names it but to construct or to test an instance, or it is the key
 * `constructor`.
 */
const mayReachRegExp = (node: ts.Identifier | ts.StringLiteralLike): boolean => {
  if (node.text === "constructor")
    return (
      ts.isIdentifier(node) ||
      ts.isElementAccessExpression(node.parent) ||
      (ts.isCallExpression(node.parent) && isKeyedCall(node.parent))
    );
  if (node.text !== "RegExp" || ts.isTypeReferenceNode(node.parent)) return false;
  const constructs =
    (ts.isNewExpression(node.parent) || ts.isCallExpression(node.parent)) && node.parent.expression === node;
  const tests =
    ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword;
  return !constructs && !tests;
};
