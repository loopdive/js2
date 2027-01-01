// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10811) `var args = arguments;`: a variable that is another name of its function's arguments object. Where the code
 * only reads its length and its elements, the entry frame (`functions/arguments-object.ts`) serves it as it serves the
 * name `arguments`, and nobody needs the object.
 */
import {
  identifierWritesOf,
  isBindingSiteName,
  isNonReferenceName,
  occurrenceIsWriteTarget,
  outermostParenthesized,
} from "../../shared/binding-writes.js";
import { hasOtherBindingOrWrite } from "../../shared/numeric-loop-index.js";
import { outermostTransparent } from "../../shared/transparent-expressions.js";
import { isResourceDeclarationList, isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import { isFunctionScopeBoundary } from "../../shared/var-scopes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { answersNumber } from "./number-operations.js";

/** The name that the top of the body of `fn` gives its arguments object, where the code only reads positions through it. */
export function argumentsAliasOf(fn: ts.FunctionLikeDeclaration): ts.Identifier | undefined {
  if (!fn.body || !ts.isBlock(fn.body)) return undefined;
  for (const statement of fn.body.statements) {
    // `using` asks the object for a method.
    if (!ts.isVariableStatement(statement) || isResourceDeclarationList(statement.declarationList)) continue;
    for (const { name, initializer } of statement.declarationList.declarations)
      if (ts.isIdentifier(name) && initializer && ts.isIdentifier(initializer) && initializer.text === "arguments")
        return hasOtherBindingOrWrite(fn, name) || !onlyReadsPositions(fn, name) ? undefined : name;
  }
  return undefined;
}

/** Whether `fn` itself reads the length or a numbered element at every mention of `alias`, and only once it has its value. */
function onlyReadsPositions(fn: ts.FunctionLikeDeclaration, alias: ts.Identifier): boolean {
  const isNumber = numbersIn(fn, alias);
  const readsPosition = ({ parent: access }: ts.Identifier): boolean => {
    if (!plainArgumentRead(access) || occurrenceIsWriteTarget(access) || ts.isDeleteExpression(access.parent))
      return false;
    return ts.isPropertyAccessExpression(access) ? access.name.text === "length" : isNumber(access.argumentExpression);
  };
  const visit = (node: ts.Node, nested: boolean): true | undefined => {
    if (ts.isIdentifier(node))
      return node === alias || node.text !== alias.text || isNonReferenceName(node)
        ? undefined
        : nested || node.pos < alias.end || !readsPosition(node) || undefined;
    return forEachChild(node, (child) => visit(child, nested || (node !== fn && isFunctionScopeBoundary(node))));
  };
  return !visit(fn, false);
}

/**
 * Whether an expression of `fn` is a Number, which a key must be for the frame to serve it. A variable is one from its
 * declaration on, where every store of its name is one: that counts namesakes too, which can only say no.
 */
function numbersIn(fn: ts.FunctionLikeDeclaration, alias: ts.Identifier): (value: ts.Expression) => boolean {
  const isNumber = (value: ts.Expression): boolean => {
    if (ts.isIdentifier(value)) return isDeclaredBefore(value) && holdsNumbers(value.text);
    if (ts.isPropertyAccessExpression(value))
      return value.name.text === "length" && ts.isIdentifier(value.expression) && value.expression.text === alias.text;
    return answersNumber(value, { isNumber, isNumberOrMissing: isNumber });
  };
  const isDeclaredBefore = (read: ts.Identifier): boolean => {
    const visit = (node: ts.Node): boolean | undefined =>
      (ts.isVariableDeclaration(node) && declares(node, read.text) && !!node.initializer && runsBefore(node, read)) ||
      forEachChild(node, visit);
    return visit(fn) === true;
  };
  /** A name that is asked for again while it is looked at depends on itself alone, as in `i += 1`. */
  const known = new Map<string, boolean>();
  const holdsNumbers = (name: string): boolean => {
    const answer = known.get(name);
    if (answer !== undefined) return answer;
    known.set(name, true);
    const holds = !forEachChild(fn, function other(node): boolean | undefined {
      return storesOther(node, name) || forEachChild(node, other);
    });
    known.set(name, holds);
    return holds;
  };
  const storesOther = (node: ts.Node, name: string): boolean => {
    if (ts.isIdentifier(node))
      return node.text === name && isBindingSiteName(node) && !ts.isVariableDeclaration(node.parent);
    if (ts.isVariableDeclaration(node) && declares(node, name))
      return node.initializer ? !isNumber(node.initializer) : !isVar(node);
    return identifierWritesOf(node).some(
      (write) =>
        write.target.text === name && write.kind !== "numeric" && !(write.kind === "value" && isNumber(write.expr)),
    );
  };
  return isNumber;
}

const declares = ({ name }: ts.VariableDeclaration, text: string): boolean =>
  ts.isIdentifier(name) && name.text === text;

/** Not so for the parameter of a `catch`, which its block alone sees. */
const isVar = ({ parent }: ts.VariableDeclaration): boolean =>
  ts.isVariableDeclarationList(parent) && isVarDeclarationList(parent);

/** Whether the code of `read` only runs behind `declaration`, in its scope. */
function runsBefore(declaration: ts.VariableDeclaration, read: ts.Node): boolean {
  const statement = declaration.parent.parent;
  const scope = ts.isForStatement(statement) && !isVar(declaration) ? statement : statement.parent;
  return declaration.end <= read.pos && !!ts.findAncestor(read, (around) => around === scope);
}

/** Whether `target` is called, so that the function it names receives the object it is read from. */
export function usesArgumentsReceiver(target: ts.Expression): boolean {
  const parent = target.parent;
  return (
    (ts.isCallExpression(parent) && parent.expression === target) ||
    (ts.isTaggedTemplateExpression(parent) && parent.tag === target)
  );
}

/** Optional chains need the base object. Type wrappers can conceal a call or assignment. */
export function plainArgumentRead(access: ts.Node): access is ts.ElementAccessExpression | ts.PropertyAccessExpression {
  if (!(ts.isElementAccessExpression(access) || ts.isPropertyAccessExpression(access)) || access.questionDotToken)
    return false;
  const target = outermostParenthesized(access);
  return outermostTransparent(target) === target && !usesArgumentsReceiver(target);
}
