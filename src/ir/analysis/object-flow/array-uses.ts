// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) What a program does with its arrays, and whether an array of `proven-arrays.ts` answers that.
import type ts from "typescript";
import { isDeleteOperand, isStoreTarget, outermostParenthesized } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { isAssignmentOperatorKind } from "../../bindings/assignment-statement-shape.js";
import { type ArrayCopy, arraysTakenBy, isCopying } from "./array-copies.js";
import type { KnownTypes } from "./known-types.js";
import { isNullish, isNumber, isPrimitive, type Known, objectsOf, type Type } from "./known.js";
import type { AbstractObject } from "./objects.js";
import { onlyNamesElements, takenApart } from "./pattern-parts.js";

/** The methods that such an array answers. */
const METHODS = {
  "Array.prototype.push": "push",
  "Array.prototype.pop": "pop",
  "Array.prototype.map": "map",
  "Array.prototype.slice": "slice",
} as const;
export type ArrayMethod = (typeof METHODS)[keyof typeof METHODS];

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

/** The path of the built-in object that the value is, where it can be no other. */
export const onlyBuiltIn = ({ types, open }: Known): string | undefined => {
  const [type, ...others] = types;
  if (open || others.length > 0 || typeof type !== "object" || !type.isBuiltIn) return undefined;
  return typeof type.origin.at === "string" ? type.origin.at : undefined;
};

/**
 * Whether `node` spells the function `path` of the language, as in `Array.from`, by a name that the file does not declare.
 * Reading it has no effect then, so nobody has to.
 */
export function isSpelled(node: ts.Expression, path: string, known: KnownTypes): boolean {
  if (onlyBuiltIn(known.expression(node)) !== path) return false;
  const [owner, name] = path.split(".");
  if (name === undefined) return api.isIdentifier(node) && node.text === owner && !known.declarationOf(node);
  return api.isPropertyAccessExpression(node) && node.name.text === name && isSpelled(node.expression, owner!, known);
}

/** The method that the call runs on its receiver, where it can be nothing but one of `METHODS`. */
export function methodOf(call: ts.CallExpression, known: KnownTypes): ArrayMethod | undefined {
  const { expression: callee, arguments: args } = call;
  if (!api.isPropertyAccessExpression(callee) || api.isOptionalChain(callee) || call.questionDotToken) return undefined;
  if (args.some(api.isSpreadElement)) return undefined;
  const path = onlyBuiltIn(known.expression(callee));
  const method = path !== undefined && path in METHODS ? METHODS[path as keyof typeof METHODS] : undefined;
  if (method === "map" && !isOwnCallback(args, known)) return undefined;
  if (method === "slice" && !areBounds(args, known)) return undefined;
  return method;
}

/** (#9848) Whether the call hands one function of the program over, whose own uses show what it does with the array. */
const isOwnCallback = ([callback, ...others]: readonly ts.Expression[], known: KnownTypes): boolean =>
  callback !== undefined && others.length === 0 && isOwnCode(known.expression(callback));

/** (#9888) Whether the arguments are where a part starts and ends. */
const areBounds = (args: readonly ts.Expression[], known: KnownTypes): boolean =>
  args.length <= 2 &&
  args.every((argument) => {
    const { types, open } = known.expression(argument);
    return !open && [...types].every(isNumber);
  });

const isOwnCode = (value: Known): boolean =>
  areFunctions(value) && objectsOf(value).every(({ isBuiltIn }) => !isBuiltIn);

/** (#9872) What the call asks `Array.isArray` about. */
export function askedForArray(call: ts.CallExpression, known: KnownTypes): ts.Expression | undefined {
  const [asked, ...others] = call.arguments;
  if (!asked || others.length > 0 || api.isSpreadElement(asked) || api.isOptionalChain(call)) return undefined;
  return isSpelled(call.expression, "Array.isArray", known) ? asked : undefined;
}

/** Whether every value is a function. */
export const areFunctions = ({ types, open }: Known): boolean =>
  !open && types.size > 0 && [...types].every((type) => typeof type !== "string" && type.code !== undefined);

/** What the file does with the values of its expressions. */
export class ArrayUses {
  /** Objects that something is done with that such an array does not answer. */
  readonly others = new Set<AbstractObject>();
  /** What the accesses find that such an array answers. */
  readonly receivers: Known[] = [];
  /** (#9888) The code that makes an array of the elements of others. */
  readonly copies: ArrayCopy[] = [];
  /** (#9848) What `map` runs on. */
  readonly mapped: Known[] = [];
  /** (#9480) What a store or a method can change. */
  readonly changed = new Set<AbstractObject>();
  /** Objects whose `length` some code sets, or that lose their last element. */
  readonly shortened = new Set<AbstractObject>();
  /** A value is used whose expression the file does not spell. */
  areAll = false;

  /** What every function inherits from. */
  readonly #aboveFunctions: ReadonlySet<AbstractObject>;

  constructor(
    private readonly known: KnownTypes,
    /** Whether iterating an array reads one index after the other and runs no other code. */
    private readonly iteratesByIndex: boolean,
    private readonly methodAt: (call: ts.CallExpression) => ArrayMethod | undefined,
  ) {
    const prototypes = objectsOf(known.flow.builtIns.prototype("Function"));
    this.#aboveFunctions = new Set(prototypes.flatMap((each) => [...each.chain()]));
  }

  #add(value: Known): void {
    for (const object of objectsOf(value)) this.others.add(object);
  }

  /** Uses that no expression shows: as a prototype, by the language, and by a container besides the `arrays`. */
  ofObjects(arrays: ReadonlyMap<AbstractObject, unknown>): void {
    const { flow } = this.known;
    for (const object of flow.objects()) {
      this.#add(object.prototypes);
      if (object.isContainer && !arrays.has(object) && !this.#isUnusedArguments(object)) this.#add(object.held());
    }
    for (const object of flow.conversions.reached()) this.others.add(object);
    this.#add(flow.thrown);
    this.#add(flow.takenApart);
  }

  readonly #arguments = new Set<AbstractObject>();
  /** The `arguments` of a call that no code asks for. */
  #isUnusedArguments(object: AbstractObject): boolean {
    const { at } = object.origin;
    return typeof at !== "string" && api.isFunctionLike(at) && !this.#arguments.has(object);
  }

  readonly visit = (node: ts.Node): void => {
    if (api.isBindingName(node) && !api.isIdentifier(node)) this.#pattern(node);
    else if (api.isIdentifier(node) && node.text === "arguments")
      for (const object of objectsOf(this.known.expression(node))) this.#arguments.add(object);
    if (api.isExpression(node) && !api.isParenthesizedExpression(node)) this.#expression(node);
    if (api.isArrayLiteralExpression(node) && !isPattern(node)) this.#copy(node);
    api.forEachChild(node, this.visit);
  };

  /** (#9528) What the parts are, the uses of their names show. */
  #pattern(node: ts.BindingPattern): void {
    const value = takenApart(node, this.known);
    if (!value) this.areAll = true;
    else if (this.iteratesByIndex && onlyNamesElements(node)) this.receivers.push(value);
    else this.#add(value);
  }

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
      if (this.#isAnswered(parent)) this.#answered(parent, value);
      else this.#add(value);
    } else if (this.#isInTurn(outer, parent) || this.#isAskedFor(outer, parent)) this.receivers.push(value);
    else if (!this.#isHandedOn(outer, parent)) this.#add(value);
  }

  /** Whether a loop (#9848) or a literal (#9888) reads its elements one after the other. */
  #isInTurn(node: ts.Expression, parent: ts.Node): boolean {
    if (!this.iteratesByIndex) return false;
    if (api.isSpreadElement(parent)) return api.isArrayLiteralExpression(parent.parent) && !isPattern(parent.parent);
    return api.isForOfStatement(parent) && parent.expression === node && !parent.awaitModifier;
  }

  #isAskedFor(node: ts.Expression, parent: ts.Node): boolean {
    return api.isCallExpression(parent) && askedForArray(parent, this.known) === node;
  }

  /** Whether it is an access of an element or of the length, or the call of a method. */
  #isAnswered(access: Access): boolean {
    const { parent } = outermostParenthesized(access);
    if (api.isCallExpression(parent) && parent.expression === access) return this.methodAt(parent) !== undefined;
    const isCalled =
      (api.isCallExpression(parent) || api.isNewExpression(parent)) && skipsTo(parent.expression, access);
    if (access.questionDotToken || isDeleteOperand(access) || isCalled) return false;
    const isStored = isStoreTarget(access);
    if (isStored && !isPlainStore(access)) return false;
    if (api.isPropertyAccessExpression(access))
      return access.name.text === "length" && (!isStored || this.#storesNumber(parent));
    const { types, open } = this.known.expression(access.argumentExpression);
    // Nothing is stored under null, so that a read there finds nothing.
    const isKey = isStored ? isNumberOrHole : (type: Type): boolean => isNumber(type) || isNullish(type);
    return !open && [...types].every(isKey) && (types.size === 0 || [...types].some(isNumber));
  }

  #answered(access: Access, receiver: Known): void {
    this.receivers.push(receiver);
    if (!isChange(access)) return;
    const { parent } = outermostParenthesized(access);
    const method = isStoreTarget(access) ? undefined : this.methodAt(parent as ts.CallExpression);
    if (method === "map") this.mapped.push(receiver);
    if (isCopying(method)) {
      this.#copy(parent as ts.CallExpression);
      return;
    }
    for (const object of objectsOf(receiver)) {
      this.changed.add(object);
      if (this.#mayShorten(access)) this.shortened.add(object);
    }
  }

  #copy(node: ArrayCopy["node"]): void {
    for (const taken of arraysTakenBy(node)) this.copies.push({ node, taken: this.known.expression(taken) });
  }

  /** Whether the change can leave fewer elements in the array. */
  #mayShorten(access: Access): boolean {
    if (!api.isPropertyAccessExpression(access)) return false;
    const { parent } = outermostParenthesized(access);
    return isStoreTarget(access) || this.methodAt(parent as ts.CallExpression) !== "push";
  }

  #storesNumber(store: ts.Node): boolean {
    const { types, open } = this.known.expression(store as ts.BinaryExpression | ts.UnaryExpression);
    return !open && types.size > 0 && [...types].every(isNumber);
  }

  /** Whether the value goes to a place whose own uses show, or only its identity matters. */
  #isHandedOn(node: ts.Expression, parent: ts.Node): boolean {
    if (api.isVariableDeclaration(parent)) return parent.initializer === node;
    if (api.isBinaryExpression(parent)) return this.#isOperand(node, parent);
    if (api.isCallExpression(parent) || api.isNewExpression(parent))
      return parent.expression !== node && (this.#runsOwnCode(parent) || this.#isStoredIn(parent));
    if (api.isPropertyAssignment(parent)) return parent.initializer === node;
    if (api.isPrefixUnaryExpression(parent)) return parent.operator === api.SyntaxKind.ExclamationToken;
    if (api.isReturnStatement(parent)) return isPlainFunction(api.findAncestor(parent, api.isFunctionLike));
    if (api.isArrowFunction(parent)) return isPlainFunction(parent);
    return (
      // The uses of the array that the literal makes show what becomes of its elements.
      api.isArrayLiteralExpression(parent) ||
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

  /** Whether the call adds its arguments to an array, whose own uses then show what becomes of them. */
  #isStoredIn(call: ts.CallExpression | ts.NewExpression): boolean {
    return api.isCallExpression(call) && this.methodAt(call) !== undefined;
  }

  /** Whether the call runs functions of the program and no others. */
  #runsOwnCode({ expression, arguments: args }: ts.CallExpression | ts.NewExpression): boolean {
    if (args?.some(api.isSpreadElement)) return false;
    if (expression.kind === api.SyntaxKind.SuperKeyword)
      return this.#derived(expression).every((fn) => this.#runsOwn(fn));
    const { types, open } = this.known.expression(expression);
    return !open && [...types].every((type) => isPrimitive(type) || (typeof type !== "string" && this.#runsOwn(type)));
  }

  /** (#9151) A class can hand on what it gets to its parent without an expression, so that has to be the program's too. */
  #runsOwn(fn: AbstractObject): boolean {
    if (fn.isBuiltIn) return false;
    if (!fn.code?.isClass) return true;
    const isOwn = (each: AbstractObject): boolean => !each.isBuiltIn && !each.prototypes.open;
    return [...fn.chain()].every((each) => this.#aboveFunctions.has(each) || isOwn(each));
  }

  /** The classes whose constructor calls `super`. */
  #derived(callee: ts.Expression): AbstractObject[] {
    const { flow } = this.known;
    const { parent } = api.findAncestor(callee, api.isConstructorDeclaration)!;
    return flow.contexts.each(parent, () => flow.madeAt(parent, "function")).flatMap((made) => made ?? []);
  }
}

/** What an array of numbers with holes gives, and what an access takes as a key: `a[undefined]` is no element. */
export const isNumberOrHole = (type: Type): boolean => isNumber(type) || type === "undefined";

/** A primitive that `==` compares with what an object converts to. */
const isConverted = (type: Type): boolean => isPrimitive(type) && !isNullish(type);

/** Whether the access, which such an array answers, is a store or finds a method. */
function isChange(access: Access): boolean {
  const { parent } = outermostParenthesized(access);
  return isStoreTarget(access) || (api.isCallExpression(parent) && skipsTo(parent.expression, access));
}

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
