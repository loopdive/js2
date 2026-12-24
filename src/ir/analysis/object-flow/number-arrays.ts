// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) Which arrays hold nothing but numbers and are only used as arrays of numbers: made by a literal or by
// `Array`, read and written under a number, asked for their `length`, and otherwise handed from one place of the file
// to another. Nothing can tell such an array from its elements and its length. It may have holes: a read then finds
// undefined, because no index is found on its prototypes.
import type ts from "typescript";
import { isAssignmentOperatorKind } from "../../bindings/assignment-statement-shape.js";
import { ts as api } from "../../../ts-api.js";
import { isDeleteOperand, isStoreTarget, outermostParenthesized } from "../../../shared/binding-writes.js";
import type { KnownTypes } from "./known-types.js";
import { isNullish, isNumber, isPrimitive, type Known, objectsOf, type Type } from "./known.js";
import type { AbstractObject } from "./objects.js";

export interface NumberArrays {
  /** Whether the file makes such an array. */
  readonly exist: boolean;
  /** Every value besides null and undefined is such an array, and there is one. */
  areAll(value: Known): boolean;
  /** `node` makes such an array, and nothing else. */
  isMadeAt(node: ts.Expression): boolean;
}

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

const isArrayFunction = ({ types, open }: Known): boolean =>
  !open && types.size === 1 && [...types].every((type) => typeof type !== "string" && type.origin.at === "Array");

export function numberArrays(source: ts.SourceFile, known: KnownTypes): NumberArrays {
  const { flow } = known;
  /** The arrays that a literal or `Array` makes. The other methods of the language make arrays at a call too. */
  const isMaker = (node: ts.Node | string): node is ts.Expression => {
    if (typeof node === "string") return false;
    if (api.isArrayLiteralExpression(node)) return !node.elements.some(api.isSpreadElement);
    if (!api.isNewExpression(node) && !api.isCallExpression(node)) return false;
    // One argument is the length, or the element undefined; several are the elements.
    const args = node.arguments ?? [];
    return args.length <= 1 && args.every(isLength) && isArrayFunction(known.expression(node.expression));
  };
  function isLength(argument: ts.Expression): boolean {
    const { types, open } = known.expression(argument);
    return !open && !api.isSpreadElement(argument) && [...types].every(isElement);
  }
  const madeAt = new Map<ts.Node, AbstractObject[]>();
  for (const object of flow.objects()) {
    const { at } = object.origin;
    if (!object.isIterable || object.isBuiltIn || !isMaker(at) || !isOnly(known.expression(at), object)) continue;
    madeAt.set(at, [...(madeAt.get(at) ?? []), object]);
  }
  const candidates = new Set([...madeAt].flatMap(([, objects]) => objects).filter(holdsNumbers));
  if (candidates.size === 0 || inheritsIndexes()) return { exist: false, areAll: () => false, isMadeAt: () => false };

  const uses = new Uses(known);
  uses.visit(source);
  uses.ofObjects();
  const accepted = new Set([...candidates].filter((array) => !uses.areAll && !uses.others.has(array)));
  const refuse = (value: Known): boolean => objectsOf(value).filter((object) => accepted.delete(object)).length > 0;
  const accepts = ({ types, open }: Known): boolean => {
    const present = [...types].filter((type) => !isNullish(type));
    return !open && present.length > 0 && present.every((type) => typeof type !== "string" && accepted.has(type));
  };
  // The code of one place makes one kind of array, and an access finds one kind.
  for (let isStable = false; !isStable; ) {
    isStable = true;
    const refuseMixed = (value: Known): void => {
      if (!accepts(value) && refuse(value)) isStable = false;
    };
    for (const objects of madeAt.values()) refuseMixed({ types: new Set(objects) });
    for (const receiver of uses.receivers) refuseMixed(receiver);
  }
  return {
    exist: accepted.size > 0,
    areAll: accepts,
    isMadeAt: (node) => accepts(known.expression(node)) && madeAt.has(node),
  };

  function isOnly({ types, open }: Known, object: AbstractObject): boolean {
    return !open && types.has(object) && [...types].every((type) => typeof type !== "string");
  }

  function holdsNumbers(array: AbstractObject): boolean {
    if (array.isHandedOut || array.enumerated) return false;
    const { types, open } = array.indexed();
    return !open && [...types].some(isNumber) && [...types].every(isElement);
  }

  function inheritsIndexes(): boolean {
    return objectsOf(flow.builtIns.prototype("Array")).some((above) =>
      [...above.chain()].some((each) => {
        const { types, open } = each.indexed();
        const isKey = (name: string): boolean => String(Number(name)) === name || name === "undefined";
        return (
          types.size > 0 || open !== undefined || each.isFixed("0") || !each.names()?.every((name) => !isKey(name))
        );
      }),
    );
  }
}

/** What the file does with the values of its expressions. */
class Uses {
  /** Objects that something is done with that an array of numbers does not answer. */
  readonly others = new Set<AbstractObject>();
  /** What the accesses find that such an array answers. */
  readonly receivers: Known[] = [];
  /** A value is used whose expression the file does not spell. */
  areAll = false;

  constructor(private readonly known: KnownTypes) {}

  #add(value: Known): void {
    for (const object of objectsOf(value)) this.others.add(object);
  }

  /** Uses that no expression shows: a prototype, a conversion and what a built-in container hands on. */
  ofObjects(): void {
    const { flow } = this.known;
    for (const object of flow.objects()) {
      this.#add(object.prototypes);
      if (object.isContainer && !this.#isUnusedArguments(object)) this.#add(object.held());
    }
    for (const object of flow.conversions.reached()) this.others.add(object);
    this.#add(flow.thrown);
  }

  readonly #arguments = new Set<AbstractObject>();
  /** The `arguments` of a call that no code asks for. */
  #isUnusedArguments = (object: AbstractObject): boolean =>
    typeof object.origin.at !== "string" && api.isFunctionLike(object.origin.at) && !this.#arguments.has(object);

  readonly visit = (node: ts.Node): void => {
    if (api.isBindingName(node) && !api.isIdentifier(node)) {
      const { parent } = node;
      this.areAll ||= !(api.isVariableDeclaration(parent) && parent.initializer);
    } else if (api.isIdentifier(node) && node.text === "arguments")
      for (const object of objectsOf(this.known.expression(node))) this.#arguments.add(object);
    if (api.isExpression(node) && !api.isParenthesizedExpression(node)) this.#expression(node);
    api.forEachChild(node, this.visit);
  };

  #expression(node: ts.Expression): void {
    if (isPattern(node)) {
      this.areAll ||= isPattern(outermostParenthesized(node).parent);
      return;
    }
    const value = this.known.expression(node);
    if (objectsOf(value).length === 0) return;
    const outer = outermostParenthesized(node);
    const { parent } = outer;
    const isReceiver =
      (api.isPropertyAccessExpression(parent) || api.isElementAccessExpression(parent)) && parent.expression === outer;
    if (isReceiver) {
      if (this.#isElementOrLength(parent)) this.receivers.push(value);
      else this.#add(value);
    } else if (!this.#isHandedOn(outer, parent)) this.#add(value);
  }

  #isElementOrLength(access: Access): boolean {
    const { parent } = outermostParenthesized(access);
    const isCalled =
      (api.isCallExpression(parent) || api.isNewExpression(parent)) && skipsTo(parent.expression, access);
    if (access.questionDotToken || isDeleteOperand(access) || isCalled) return false;
    if (api.isPropertyAccessExpression(access)) return access.name.text === "length" && !isStoreTarget(access);
    const { types, open } = this.known.expression(access.argumentExpression);
    const isIndex = !open && [...types].every(isElement) && (types.size === 0 || [...types].some(isNumber));
    return isIndex && (!isStoreTarget(access) || isPlainStore(access));
  }

  /** Whether the value goes to a place whose own uses show, or only its identity matters. */
  #isHandedOn(node: ts.Expression, parent: ts.Node): boolean {
    if (api.isVariableDeclaration(parent)) return parent.initializer === node && api.isIdentifier(parent.name);
    if (api.isBinaryExpression(parent)) return this.#isOperand(node, parent);
    if (api.isCallExpression(parent) || api.isNewExpression(parent))
      return parent.expression !== node && this.#runsOwnCode(parent);
    if (api.isPropertyAssignment(parent)) return parent.initializer === node;
    if (api.isPrefixUnaryExpression(parent)) return parent.operator === api.SyntaxKind.ExclamationToken;
    if (api.isReturnStatement(parent)) return isPlainFunction(api.findAncestor(parent, api.isFunctionLike));
    if (api.isArrowFunction(parent)) return isPlainFunction(parent);
    return (
      api.isConditionalExpression(parent) ||
      api.isIfStatement(parent) ||
      api.isWhileStatement(parent) ||
      api.isDoStatement(parent) ||
      api.isForStatement(parent) ||
      api.isExpressionStatement(parent) ||
      api.isTypeOfExpression(parent) ||
      api.isVoidExpression(parent)
    );
  }

  #isOperand(node: ts.Expression, { left, right, operatorToken: { kind } }: ts.BinaryExpression): boolean {
    switch (kind) {
      case api.SyntaxKind.EqualsToken:
        return node === left ? api.isIdentifier(left) : !isPattern(left);
      case api.SyntaxKind.EqualsEqualsToken:
      case api.SyntaxKind.ExclamationEqualsToken:
        return [left, right].every(
          (side) => !this.known.expression(side).open && ![...this.known.expression(side).types].some(isConverted),
        );
      case api.SyntaxKind.EqualsEqualsEqualsToken:
      case api.SyntaxKind.ExclamationEqualsEqualsToken:
      case api.SyntaxKind.CommaToken:
      case api.SyntaxKind.AmpersandAmpersandToken:
      case api.SyntaxKind.BarBarToken:
      case api.SyntaxKind.QuestionQuestionToken:
        return true;
      default:
        return false;
    }
  }

  /** Whether the call runs functions of the file and no others. */
  #runsOwnCode({ expression, arguments: args }: ts.CallExpression | ts.NewExpression): boolean {
    const { types, open } = this.known.expression(expression);
    // A class can hand on what it gets to a built-in one without an expression.
    const isOwn = [...types].every(
      (type) => isPrimitive(type) || (typeof type !== "string" && !type.isBuiltIn && !type.code?.isClass),
    );
    return !open && isOwn && !args?.some(api.isSpreadElement);
  }
}

/** What an array of numbers with holes gives, and also takes as a key: `a[undefined]` is no element. */
const isElement = (type: Type): boolean => isNumber(type) || type === "undefined";

/** A primitive that `==` compares with what an object converts to. */
const isConverted = (type: Type): boolean => isPrimitive(type) && !isNullish(type);

const skipsTo = (outer: ts.Expression, node: ts.Expression): boolean => outer === outermostParenthesized(node);

/** The target of `=`, of an operator that stores, or of a step. */
function isPlainStore(access: Access): boolean {
  const outer = outermostParenthesized(access);
  const { parent } = outer;
  if (api.isPrefixUnaryExpression(parent) || api.isPostfixUnaryExpression(parent)) return true;
  return (
    api.isBinaryExpression(parent) &&
    parent.left === outer &&
    isAssignmentOperatorKind(parent.operatorToken.kind) &&
    !isPattern(outermostParenthesized(parent).parent)
  );
}

/** The literal on the left of an assignment, which takes a value apart. */
function isPattern(node: ts.Node): boolean {
  if (!api.isArrayLiteralExpression(node) && !api.isObjectLiteralExpression(node)) return false;
  const outer = outermostParenthesized(node);
  const { parent } = outer;
  if (api.isForOfStatement(parent) || api.isForInStatement(parent)) return parent.initializer === outer;
  if (api.isBinaryExpression(parent) && parent.left === outer)
    return parent.operatorToken.kind === api.SyntaxKind.EqualsToken;
  const holder = api.isPropertyAssignment(parent) || api.isSpreadElement(parent) ? parent.parent : parent;
  return isPattern(holder);
}

/** What it returns goes to the caller as it is. */
const isPlainFunction = (fn: ts.Node | undefined): boolean =>
  fn !== undefined &&
  !(fn as ts.FunctionLikeDeclaration).asteriskToken &&
  !(api.getCombinedModifierFlags(fn as ts.Declaration) & api.ModifierFlags.Async);
