// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9007) Whether a program may make an object whose prototype is a function: it needs the proxy carrier, which links one
 * (`prototype-chain-links.ts`). The creation of one that this misses aborts by name.
 */
import {
  assignedValue,
  isAssignmentOperator,
  isStoreOnlyTarget,
  isNonReferenceName,
  isStoreTarget,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { literalFieldName } from "./literal-field-name.js";

/**
 * The static that `node` names as a member: `create` of `Object.create`, or of a pattern that takes it from `Object`, a
 * declaration's (`var { create: c } = Object`) or an assignment's (`({ create: ns.create } = Object)`).
 */
function memberName(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return literalFieldName(node);
  const key =
    ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)
      ? (node.propertyName ?? node.name)
      : (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && isStoreTarget(node.parent)
        ? node.name
        : undefined;
  return key && (ts.isIdentifier(key) || ts.isStringLiteral(key)) ? key.text : undefined;
}

/** The value of `F.prototype = value`, the prototype of what `new F` makes. */
function instancePrototype(node: ts.Node): ts.Expression | undefined {
  if (!ts.isBinaryExpression(node) || !isAssignmentOperator(node.operatorToken.kind)) return undefined;
  return memberName(skipOuterExpressions(node.left)) === "prototype" ? assignedValue(node) : undefined;
}

/** `Function` as a value: not what a call or `new` calls, the object of a member, or what `instanceof` asks. */
function isFunctionValue(node: ts.Node): boolean {
  if (!ts.isIdentifier(node) || node.text !== "Function" || isNonReferenceName(node)) return false;
  const { parent } = node;
  if (ts.isBinaryExpression(parent)) return parent.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword;
  const isUsed = ts.isCallExpression(parent) || ts.isNewExpression(parent) || ts.isPropertyAccessExpression(parent);
  return !(isUsed && parent.expression === node);
}

/** A function, or a call or `new` of `Function`, `Function.prototype`, or the prototype of another value. */
function spellsFunction(value: ts.Expression): boolean {
  if (ts.isFunctionExpression(value) || ts.isArrowFunction(value) || ts.isClassExpression(value)) return true;
  const isFunction = (object: ts.Expression) => ts.isIdentifier(object) && object.text === "Function";
  if (ts.isCallExpression(value) || ts.isNewExpression(value)) {
    const callee = skipOuterExpressions(value.expression);
    return isFunction(callee) || memberName(callee) === "getPrototypeOf";
  }
  return memberName(value) === "prototype" && isFunction((value as ts.PropertyAccessExpression).expression);
}

/** Reads the nodes of a program one by one, then answers. `created` is the first argument of an `Object.create` call. */
export function functionPrototypeSurvey() {
  const functionNames = new Set<string>();
  const givenNames = new Set<string>();
  let [givesFunction, readsPrototypes, createIsValue] = [false, false, false];
  let [givesNewTarget, passesFunction] = [false, false];
  return {
    note(node: ts.Node, created: ts.Expression | undefined): void {
      const given = created ?? instancePrototype(node);
      if (given) {
        const value = skipOuterExpressions(given);
        givesFunction ||= spellsFunction(value);
        if (ts.isIdentifier(value)) givenNames.add(value.text);
      }
      const isFunction =
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        (ts.isVariableDeclaration(node) &&
          !!node.initializer &&
          spellsFunction(skipOuterExpressions(node.initializer)));
      if (isFunction && node.name && ts.isIdentifier(node.name)) functionNames.add(node.name.text);
      const member = memberName(node);
      givesNewTarget ||= member === "construct" && ts.isCallExpression(node.parent) && node.parent.arguments.length > 2;
      passesFunction ||= isFunctionValue(node);
      readsPrototypes ||= member === "getPrototypeOf";
      createIsValue ||=
        member === "create" &&
        !(ts.isCallExpression(node.parent) && node.parent.expression === node) &&
        !(ts.isExpression(node) && isStoreOnlyTarget(node));
    },
    /**
     * Bundlers call both statics by names of their own: `__create(__getProtoOf(module))`. `Reflect.construct(F, [],
     * Function)` makes an object whose prototype is `Function.prototype`, a function.
     */
    mayLinkFunction: (): boolean =>
      givesFunction ||
      (createIsValue && readsPrototypes) ||
      (givesNewTarget && passesFunction) ||
      [...givenNames].some((name) => functionNames.has(name)),
  };
}
