// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) What a program does with its arrays, and whether an array of `proven-arrays.ts` answers that.
import type ts from "typescript";
import { isDeleteOperand, isStoreTarget, outermostParenthesized } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { isValueBridgeName } from "../../../shared/contracts/value-bridge-abi.js";
import { isAssignmentOperatorKind } from "../../bindings/assignment-statement-shape.js";
import { isEqualityOperator } from "../operand-admissibility.js";
import type { ArrayCopy } from "./array-copies.js";
import { type ArrayMethod, isChanging, isCopying, isSearching, isVisiting } from "./array-methods.js";
import type { KnownTypes } from "./known-types.js";
import { isNullish, isNumber, isPrimitive, type Known, objectsOf, onlyHolds, type Type } from "./known.js";
import { type AbstractObject, oneObject } from "./objects.js";
import { type Access, isAccess, isFunction } from "./source-index.js";
import type { NumberMemoryUses } from "./number-memory-uses.js";
import { onlyBuiltIn, spelledBuiltIn } from "./only-built-in.js";
import { onlyNamesElements, takenApart } from "./pattern-parts.js";

const isBridge = (node: ts.Node | undefined): boolean =>
  !!node && api.isIdentifier(node) && isValueBridgeName(node.text);

/** (#9872) What the call asks `Array.isArray` about. */
export function askedForArray(call: ts.CallExpression, known: KnownTypes): ts.Expression | undefined {
  const [asked, ...others] = call.arguments;
  if (!asked || others.length > 0 || api.isSpreadElement(asked) || api.isOptionalChain(call)) return undefined;
  const callee = call.expression;
  if (!api.isPropertyAccessExpression(callee) || spelledBuiltIn(callee, known) !== "Array.isArray") return undefined;
  // A getter can return the original function and still do observable work.
  const untouched = onlyHolds(
    known.expression(callee.expression),
    (owner) => typeof owner === "object" && known.flow.outside.leaves(owner, callee.name.text),
  );
  return untouched ? asked : undefined;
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
  /** (#9848) What the methods run on that pass a hole over. */
  readonly skipped: Known[] = [];
  /** (#10807) What `sort` runs on, which leaves holes behind undefined. */
  readonly sorted: Known[] = [];
  /** (#10831) What `fill` and `reverse` run on, which keep undefined and holes apart. */
  readonly moved: Known[] = [];
  /** (#9480) What a store or a method can change. */
  readonly changed = new Set<AbstractObject>();
  /** Objects whose `length` some code sets, or that lose their last element. */
  readonly shortened = new Set<AbstractObject>();
  /** (#10758) The code whose arrays some other code tells from one another. */
  readonly #compared = new Set<ts.Node | string>();
  /** A value is used whose expression the file does not spell. */
  areAll = false;

  /** What every function inherits from. */
  readonly #aboveFunctions: ReadonlySet<AbstractObject>;

  constructor(
    private readonly known: KnownTypes,
    /** Whether iterating an array reads one index after the other and runs no other code. */
    private readonly iteratesByIndex: boolean,
    private readonly methodAt: (call: ts.CallExpression) => ArrayMethod | undefined,
    private readonly typedArrays: Pick<NumberMemoryUses, "isAnswered" | "isListed">,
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
    flow.conversions.collectInspected(this.others);
    this.#add(flow.thrown);
    this.#add(flow.takenApart);
  }

  /** Whether some code can tell two arrays that `maker` made from each other. */
  isCompared(maker: ts.Expression): boolean {
    return this.#compared.has(maker);
  }

  /** Notes what can have made both values, which some code compares. */
  #compare(one: Known, other: Known): void {
    const [makers, others] = [one, other].map((value) => new Set(objectsOf(value).map(({ origin }) => origin.at)));
    for (const at of makers!) if (other.open || others!.has(at)) this.#compared.add(at);
    if (one.open) others!.forEach((at) => this.#compared.add(at));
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
    if (api.isBinaryExpression(node) && isEqualityOperator(node.operatorToken.kind))
      this.#compare(this.known.expression(node.left), this.known.expression(node.right));
    if (api.isArrayLiteralExpression(node) && !isPattern(node))
      for (const { expression } of node.elements.filter(api.isSpreadElement))
        this.#copy(node, this.known.expression(expression));
    api.forEachChild(node, this.visit);
  };

  /** (#9528) What the parts are, the uses of their names show. */
  #pattern(node: ts.BindingPattern): void {
    const value = takenApart(node, this.known);
    if (!value) this.areAll = true;
    else if (this.iteratesByIndex && onlyNamesElements(node) && !hasTypedArray(value)) this.receivers.push(value);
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
    if (hasTypedArray(value)) {
      if (this.typedArrays.isAnswered(outer, value)) this.receivers.push(value);
      else if (!this.#isHandedOn(outer, parent) || this.#isReadByMethod(parent)) this.#add(value);
      return;
    }
    const isReceiver = isAccess(parent) && parent.expression === outer;
    if (isReceiver) {
      if (this.#isAnswered(parent)) this.#answered(parent, value);
      else this.#add(value);
    } else if (
      this.#isInTurn(outer, parent) ||
      this.#isAskedFor(outer, parent) ||
      this.typedArrays.isListed(outer, value)
    )
      this.receivers.push(value);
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
    if (access.questionDotToken || isDeleteOperand(access) || isCallee(access)) return false;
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
    const call = parent as ts.CallExpression;
    const method = isStoreTarget(access) ? undefined : this.methodAt(call);
    if (method === "sort") this.sorted.push(receiver);
    if (method === "fill" || method === "reverse") this.moved.push(receiver);
    if (isVisiting(method) || (method === "indexOf" && this.#mayBeUndefined(call.arguments[0]!)))
      this.skipped.push(receiver);
    if (isCopying(method)) this.#copy(call, receiver);
    if (method === "concat") this.#added(call);
    if (isSearching(method))
      for (const object of objectsOf(receiver))
        this.#compare(this.known.expression(call.arguments[0]!), object.indexed());
    if (method && !isChanging(method)) return;
    for (const object of objectsOf(receiver)) {
      this.changed.add(object);
      if (this.#mayShorten(access)) this.shortened.add(object);
    }
  }

  #copy(node: ArrayCopy["node"], taken: Known): void {
    this.copies.push({ node, taken });
  }

  /** (#9979) `concat` takes the elements of the arrays among its arguments. */
  #added(call: ts.CallExpression): void {
    for (const given of call.arguments.map((argument) => this.known.expression(argument))) {
      if (objectsOf(given).length === 0) continue;
      this.receivers.push(given);
      this.#copy(call, given);
    }
  }

  #mayBeUndefined(value: ts.Expression): boolean {
    const { types, open } = this.known.expression(value);
    return open !== undefined || types.has("undefined");
  }

  /** Whether the change can leave fewer elements in the array. */
  #mayShorten(access: Access): boolean {
    if (!api.isPropertyAccessExpression(access)) return false;
    const { parent } = outermostParenthesized(access);
    return isStoreTarget(access) || this.methodAt(parent as ts.CallExpression) === "pop";
  }

  #storesNumber(store: ts.Node): boolean {
    const { types, open } = this.known.expression(store as ts.BinaryExpression | ts.UnaryExpression);
    return !open && types.size > 0 && [...types].every(isNumber);
  }

  /** Whether the value goes to a place whose own uses show, or only its identity matters. */
  #isHandedOn(node: ts.Expression, parent: ts.Node): boolean {
    if (
      api.isVariableDeclaration(parent) ||
      api.isParameter(parent) ||
      api.isPropertyDeclaration(parent) ||
      api.isPropertyAssignment(parent)
    )
      return parent.initializer === node;
    if (api.isBinaryExpression(parent)) return this.#isOperand(node, parent);
    if (api.isCallExpression(parent) || api.isNewExpression(parent))
      return parent.expression !== node && (this.#runsOwnCode(parent, node) || this.#isStoredIn(parent));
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

  /** (#10028) Whether it is the call of a method that does more with an array than to store it. */
  #isReadByMethod(call: ts.Node): boolean {
    const method = api.isCallExpression(call) ? this.methodAt(call) : undefined;
    return method !== undefined && method !== "push";
  }

  /** Whether the call adds its arguments to an array, whose own uses then show what becomes of them. */
  #isStoredIn(call: ts.CallExpression | ts.NewExpression): boolean {
    return api.isCallExpression(call) && this.methodAt(call) !== undefined;
  }

  /** Follow only a call whose arguments stay in the code we inspect. */
  #runsOwnCode(call: ts.CallExpression | ts.NewExpression, argument: ts.Expression): boolean {
    const { expression, arguments: args } = call;
    if (args?.some(api.isSpreadElement)) return false;
    if (expression.kind === api.SyntaxKind.SuperKeyword)
      return this.#derived(expression).every((fn) => this.#runsOwn(fn));
    // A bridge's body never runs: the realm or the host gets its arguments.
    if (isBridge(expression)) return false;
    const target = this.known.expression(expression);
    if (
      api.isPropertyAccessExpression(expression) &&
      api.isCallExpression(call) &&
      onlyBuiltIn(target) === "Function.prototype.call"
    )
      return argument !== call.arguments[0] && this.#forwardsToOwn(call, expression.expression);
    return (
      !target.open &&
      [...target.types].every((type) => isPrimitive(type) || (typeof type !== "string" && this.#runsOwn(type)))
    );
  }

  /** The original .call forwards the arguments after thisArg. A getter returning it can still run code. */
  #forwardsToOwn(call: ts.CallExpression, owner: ts.Expression): boolean {
    if (!api.isIdentifier(owner) || isBridge(owner) || api.isOptionalChain(call)) return false;
    const fn = oneObject(this.known.expression(owner));
    if (!fn?.code || fn.isBuiltIn || fn.isHandedOut) return false;
    const { at } = fn.origin;
    if (typeof at === "string" || !isFunction(at) || !isPlainFunction(at) || isBridge(at.name)) return false;
    return this.known.flow.functions.isOnlyCallee(call, at);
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

const hasTypedArray = (value: Known): boolean => objectsOf(value).some((object) => object.isTypedArray);

/** A primitive that `==` compares with what an object converts to. */
const isConverted = (type: Type): boolean => isPrimitive(type) && !isNullish(type);

/** Whether the access, which such an array answers, is a store or finds a method. */
function isChange(access: Access): boolean {
  const { parent } = outermostParenthesized(access);
  return isStoreTarget(access) || (api.isCallExpression(parent) && skipsTo(parent.expression, access));
}

const skipsTo = (outer: ts.Expression, node: ts.Expression): boolean => outer === outermostParenthesized(node);

/** Whether a call or `new` runs what the access finds. */
export function isCallee(access: Access): boolean {
  const { parent } = outermostParenthesized(access);
  return (api.isCallExpression(parent) || api.isNewExpression(parent)) && skipsTo(parent.expression, access);
}

/** The target of `=`, of an operator that stores, or of a step. */
export function isPlainStore(access: Access): boolean {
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
