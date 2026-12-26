// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9655) Whether the box that makes an object hands it over for good: a local name holds it, and the last thing that
 * the box does with it is to pass or return it. Then the other box may change it, as nobody else sees that.
 *
 * Every expression of the box with the object must be one that is understood here. Whatever is not counts as a use.
 */
import type * as TS from "typescript";
import type { KnownTypes } from "../../ir/analysis/object-flow/known-types.js";
import { objectsOf, ownObjects } from "../../ir/analysis/object-flow/known.js";
import type { AbstractObject } from "../../ir/analysis/object-flow/objects.js";
import { ts } from "../../ts-api.js";

export interface Handover {
  readonly known: KnownTypes;
  /** Whether the code belongs to a box that made the object. */
  isOwn(node: TS.Node): boolean;
  /** Whether the code belongs to the box that changes the object. */
  isTaker(node: TS.Node): boolean;
}

export function isHandedOver(object: AbstractObject, uses: readonly TS.Expression[], handover: Handover): boolean {
  const { known, isOwn, isTaker } = handover;
  const isHeld = [...known.flow.objects()].some(
    (each) => !(each.madeBy && isTaker(each.madeBy)) && each.held().types.has(object),
  );
  return !isHeld && uses.every((use) => isTaker(use) || (isOwn(use) && isUnderstood(use, handover)));
}

function isUnderstood(use: TS.Expression, handover: Handover): boolean {
  if (ts.isParenthesizedExpression(use)) return true;
  if (ts.isIdentifier(use)) {
    const declaration = handover.known.declarationOf(use);
    return declaration !== undefined && isLocal(declaration) && isUsedBefore(use, declaration, handover);
  }
  const isNew = ts.isObjectLiteralExpression(use) || ts.isArrayLiteralExpression(use);
  // A method such as `sort` gives the object that a name still holds.
  if (ts.isCallExpression(use) && isDropped(use.parent)) return true;
  if (!isNew && !(ts.isCallExpression(use) && runsOnly(use, handover, handover.isOwn))) return false;
  const { parent } = outermost(use);
  return isDropped(parent) || isGiven(use, handover) || (ts.isVariableDeclaration(parent) && isLocal(parent));
}

/** `node` is the statement around a value that nothing uses. */
const isDropped = (node: TS.Node): boolean => ts.isExpressionStatement(node);

/** The call runs only functions made by code that `isRight`. */
function runsOnly(call: TS.CallExpression, { known }: Handover, isRight: (code: TS.Node) => boolean): boolean {
  const callee = known.expression(call.expression);
  return callee.open === undefined && objectsOf(callee).every(({ madeBy }) => madeBy !== undefined && isRight(madeBy));
}

/** A name in a block that gets one value there. */
function isLocal(declaration: TS.Node): declaration is TS.VariableDeclaration & { name: TS.Identifier } {
  if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return false;
  const { parent: list } = declaration;
  const isConstant = ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0;
  if (!isConstant || !ts.isVariableStatement(list.parent) || list.parent.modifiers?.length) return false;
  return !ts.isCaseOrDefaultClause(list.parent.parent);
}

const outermost = (node: TS.Expression): TS.Expression =>
  ts.isParenthesizedExpression(node.parent) ? outermost(node.parent) : node;

const isReturned = (node: TS.Expression): boolean => {
  const { parent } = outermost(node);
  return ts.isReturnStatement(parent) || ts.isArrowFunction(parent);
};

/** An argument of a call that runs only functions of the box that changes the object. */
function isPassed(node: TS.Expression, handover: Handover): boolean {
  const argument = outermost(node);
  const { parent } = argument;
  if (!ts.isCallExpression(parent) || parent.expression === argument) return false;
  return runsOnly(parent, handover, handover.isTaker);
}

const isGiven = (node: TS.Expression, handover: Handover): boolean => isReturned(node) || isPassed(node, handover);

/** `use` hands the object over behind all other uses of the name, or it is one of those others. */
function isUsedBefore(use: TS.Identifier, declaration: TS.VariableDeclaration, handover: Handover): boolean {
  const block = declaration.parent.parent.parent;
  const names = namesIn(block, declaration, handover);
  const passed = names.filter((name) => isPassed(name, handover));
  const [last, second] = passed;
  if (second || names.some((name) => isInFinally(name, block)) || leavesFunction(use, block)) return false;
  if (use === last) return !isRepeated(use, block);
  const isBefore = !last || use.end < statementOf(last).pos;
  return isBefore && (isReturned(use) || isLooked(use, handover));
}

/** Methods of the language whose result has nothing to do with the array itself, unlike an iterator over it. */
const LEAVES_NOTHING = /^(at|concat|includes|indexOf|join|lastIndexOf|pop|push|shift|slice|splice|unshift)$/;

/** The code reads or stores a property, or runs a method of the language on the object. */
function isLooked(use: TS.Identifier, { known }: Handover): boolean {
  const { parent } = use;
  if (ts.isForOfStatement(parent)) return parent.expression === use;
  if (!ts.isPropertyAccessExpression(parent) && !ts.isElementAccessExpression(parent)) return false;
  if (parent.expression !== use) return false;
  const isCalled = ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
  if (!isCalled) return true;
  const method = known.expression(parent);
  const isNamed = ts.isPropertyAccessExpression(parent) && LEAVES_NOTHING.test(parent.name.text);
  return isNamed && method.open === undefined && ownObjects(method).length === 0;
}

function namesIn(block: TS.Node, declaration: TS.VariableDeclaration, { known }: Handover): TS.Identifier[] {
  const found: TS.Identifier[] = [];
  const visit = (node: TS.Node): void => {
    if (ts.isIdentifier(node) && node !== declaration.name && known.declarationOf(node) === declaration)
      found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(block);
  return found;
}

function* between(node: TS.Node, block: TS.Node): Iterable<TS.Node> {
  for (let at = node; at !== block; at = at.parent) yield at;
}

const leavesFunction = (node: TS.Node, block: TS.Node): boolean =>
  [...between(node, block)].some((each) => ts.isFunctionLike(each) || ts.isClassLike(each));

const isRepeated = (node: TS.Node, block: TS.Node): boolean =>
  [...between(node, block)].some((each) => ts.isIterationStatement(each, false));

const isInFinally = (node: TS.Node, block: TS.Node): boolean =>
  [...between(node, block)].some(({ parent }) => ts.isTryStatement(parent) && parent.finallyBlock !== undefined);

const statementOf = (node: TS.Node): TS.Node => (ts.isStatement(node) ? node : statementOf(node.parent));
