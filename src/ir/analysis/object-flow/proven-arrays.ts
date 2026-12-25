// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) Which arrays are only used as such: made by a literal or by `Array`, read and written under a number, asked
// for or given their `length`, changed by the methods below, and otherwise handed from one place of the file to another.
// Nothing can tell such an array from its elements and its length. It may have holes: a read then finds undefined,
// because no index is found on its prototypes. (#9151) The elements are numbers, or any values whose types are known.
import type ts from "typescript";
import { isAssignmentOperatorKind } from "../../bindings/assignment-statement-shape.js";
import { ts as api } from "../../../ts-api.js";
import { isDeleteOperand, isStoreTarget, outermostParenthesized } from "../../../shared/binding-writes.js";
import type { KnownTypes } from "./known-types.js";
import { isNullish, isNumber, isPrimitive, join, type Known, objectsOf, type Type, UNDEFINED } from "./known.js";
import { isOnlyInt32 } from "./numbers.js";
import { type AbstractObject, SYMBOL } from "./objects.js";
import { onlyNamesElements, takenApart } from "./pattern-parts.js";

/** `number`: the elements are numbers, and undefined. (#9480) `int32`: they are nothing else, in a fixed array. */
export type ElementKind = "int32" | "number" | "value";

/** (#9480) `fixed`: a literal makes the array, and nothing changes it after that. */
export type ArrayKind =
  | { readonly form: "fixed"; readonly elements: ElementKind }
  | { readonly form: "growing"; readonly elements: Exclude<ElementKind, "int32"> };

/** The methods that such an array answers. */
const METHODS = { "Array.prototype.push": "push", "Array.prototype.pop": "pop" } as const;
export type ArrayMethod = (typeof METHODS)[keyof typeof METHODS];

export interface ProvenArrays {
  /** Whether the file makes such an array. */
  readonly exist: boolean;
  /** What the arrays hold, where every value besides null and undefined is such an array of one kind, and there is one. */
  kindOf(value: Known): ArrayKind | undefined;
  /** What a read under some index can give. */
  elementOf(value: Known): Known;
  /** What the array holds that `node` makes, where it makes such an array and nothing else. */
  kindMadeAt(node: ts.Expression): ArrayKind | undefined;
  methodAt(call: ts.CallExpression): ArrayMethod | undefined;
}

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

const onlyBuiltIn = ({ types, open }: Known): string | undefined => {
  const [type, ...others] = types;
  if (open || others.length > 0 || typeof type !== "object" || !type.isBuiltIn) return undefined;
  return typeof type.origin.at === "string" ? type.origin.at : undefined;
};

export function provenArrays(source: ts.SourceFile, known: KnownTypes): ProvenArrays {
  const { flow } = known;
  /** The arrays that a literal or `Array` makes. The other methods of the language make arrays at a call too. */
  const isMaker = (node: ts.Node | string): node is ts.Expression => {
    if (typeof node === "string") return false;
    if (api.isArrayLiteralExpression(node)) return !node.elements.some(api.isSpreadElement);
    if (!api.isNewExpression(node) && !api.isCallExpression(node)) return false;
    // One argument is the length, or the element undefined; several are the elements.
    const args = node.arguments ?? [];
    return args.length <= 1 && args.every(isLength) && onlyBuiltIn(known.expression(node.expression)) === "Array";
  };
  function isLength(argument: ts.Expression): boolean {
    const { types, open } = known.expression(argument);
    return !open && !api.isSpreadElement(argument) && [...types].every(isNumberOrHole);
  }
  const madeAt = new Map<ts.Node, AbstractObject[]>();
  const accepted = new Map<AbstractObject, ArrayKind>();
  for (const object of flow.objects()) {
    const { at } = object.origin;
    if (!object.isIterable || object.isBuiltIn || !isMaker(at) || !isOnly(known.expression(at), object)) continue;
    madeAt.set(at, [...(madeAt.get(at) ?? []), object]);
    const elements = kindHeldBy(object);
    if (elements) accepted.set(object, { elements, form: "growing" });
  }
  const uses = new Uses(known, iteratesByIndex());
  const methodAt = (call: ts.CallExpression): ArrayMethod | undefined => methodOf(call, known);
  if (accepted.size > 0) {
    uses.visit(source);
    uses.ofObjects(accepted);
  }
  /** Something else is done with the array, and so perhaps with what it holds. */
  const refuse = (array: AbstractObject): void => {
    if (accepted.delete(array)) objectsOf(array.held()).forEach(refuse);
  };
  if (uses.areAll || inheritsIndexes()) accepted.clear();
  uses.others.forEach(refuse);
  for (const [array, { elements }] of accepted)
    if (api.isArrayLiteralExpression(array.origin.at as ts.Node) && !uses.changed.has(array))
      accepted.set(array, { elements: isPacked(array) ? "int32" : elements, form: "fixed" });
  const kindOf = ({ types, open }: Known): ArrayKind | undefined => {
    const present = [...types].filter((type) => !isNullish(type));
    const [kind, ...others] = present.map((type) => (typeof type === "string" ? undefined : accepted.get(type)));
    return !open && others.every((other) => other && kind && isSameArrayKind(kind, other)) ? kind : undefined;
  };
  // The code of one place makes one kind of array, and an access finds one kind.
  for (let isSettled = false; !isSettled; ) {
    isSettled = true;
    const agree = (value: Known): void => {
      const arrays = objectsOf(value).filter((object) => accepted.has(object));
      if (arrays.length === 0 || kindOf(value)) return;
      isSettled = false;
      const isOnlyArrays =
        !value.open && [...value.types].every((type) => isNullish(type) || arrays.includes(type as AbstractObject));
      const kind = isOnlyArrays ? commonKind(arrays.map((array) => accepted.get(array)!)) : undefined;
      for (const array of arrays) {
        if (kind) accepted.set(array, kind);
        else refuse(array);
      }
    };
    for (const objects of madeAt.values()) agree({ types: new Set(objects) });
    uses.receivers.forEach(agree);
  }
  return {
    exist: accepted.size > 0,
    kindOf,
    elementOf: (value) => join(UNDEFINED, ...objectsOf(value).map((array) => array.indexed())),
    kindMadeAt: (node) => (madeAt.has(node) ? kindOf(known.expression(node)) : undefined),
    methodAt,
  };

  function isOnly({ types, open }: Known, object: AbstractObject): boolean {
    return !open && types.has(object) && [...types].every((type) => typeof type !== "string");
  }

  function kindHeldBy(array: AbstractObject): "number" | "value" | undefined {
    if (array.isHandedOut || array.enumerated) return undefined;
    const { types, open } = array.indexed();
    if (open) return undefined;
    return [...types].some(isNumber) && [...types].every(isNumberOrHole) ? "number" : "value";
  }

  /**
   * Whether the file leaves the iteration of arrays as it is, which reads one index after the other. An object that the
   * analysis does not know can be a prototype of an array or of its iterator, as that of `JSON.parse("[1]")` is.
   */
  function iteratesByIndex(): boolean {
    const isPlain = (prototype: Known, keys: readonly string[]): boolean =>
      objectsOf(join(prototype, flow.outside.anyObject))
        .flatMap((object) => [...object.chain()])
        .every(
          (each) => each.names()?.every((name) => !keys.includes(name)) && !keys.some((key) => each.isRemoved(key)),
        );
    const { builtIns } = flow;
    return (
      isPlain(builtIns.prototype("Array"), [SYMBOL]) && isPlain(builtIns.prototype("Iterator"), ["next", "return"])
    );
  }

  function inheritsIndexes(): boolean {
    return objectsOf(flow.builtIns.prototype("Array")).some((above) =>
      [...above.chain()].some((each) => {
        const { types, open } = each.indexed();
        const isKey = (name: string): boolean =>
          String(Number(name)) === name || name === "undefined" || name === "null";
        return (
          types.size > 0 || open !== undefined || each.isFixed("0") || !each.names()?.every((name) => !isKey(name))
        );
      }),
    );
  }
}

export const isSameArrayKind = (one: ArrayKind, other: ArrayKind): boolean =>
  one.elements === other.elements && one.form === other.form;

/** What can stand for arrays of all the kinds. */
function commonKind(kinds: readonly ArrayKind[]): ArrayKind | undefined {
  const form = kinds.some((kind) => kind.form === "growing") ? "growing" : "fixed";
  const held = new Set(kinds.map(({ elements }) => elements));
  if (held.has("value")) return held.size === 1 ? { elements: "value", form } : undefined;
  return form === "fixed" && held.size === 1 ? kinds[0] : { elements: "number", form };
}

/** Whether every element of the literal's array is there, and an int32. */
const isPacked = (array: AbstractObject): boolean =>
  !(array.origin.at as ts.ArrayLiteralExpression).elements.some(api.isOmittedExpression) &&
  isOnlyInt32(array.indexed());

/** The method that the call runs on its receiver, where it can be nothing but one of `METHODS`. */
function methodOf(call: ts.CallExpression, known: KnownTypes): ArrayMethod | undefined {
  const { expression: callee, arguments: args } = call;
  if (!api.isPropertyAccessExpression(callee) || api.isOptionalChain(callee) || call.questionDotToken) return undefined;
  if (args.some(api.isSpreadElement)) return undefined;
  const path = onlyBuiltIn(known.expression(callee));
  return path !== undefined && path in METHODS ? METHODS[path as keyof typeof METHODS] : undefined;
}

/** What the file does with the values of its expressions. */
class Uses {
  /** Objects that something is done with that such an array does not answer. */
  readonly others = new Set<AbstractObject>();
  /** What the accesses find that such an array answers. */
  readonly receivers: Known[] = [];
  /** What a store or a method can change. */
  readonly changed = new Set<AbstractObject>();
  /** A value is used whose expression the file does not spell. */
  areAll = false;

  constructor(
    private readonly known: KnownTypes,
    private readonly iteratesByIndex: boolean,
  ) {}

  #add(value: Known): void {
    for (const object of objectsOf(value)) this.others.add(object);
  }

  /** Uses that no expression shows: a prototype, a conversion and what a container besides the `arrays` hands on. */
  ofObjects(arrays: ReadonlyMap<AbstractObject, unknown>): void {
    const { flow } = this.known;
    for (const object of flow.objects()) {
      this.#add(object.prototypes);
      if (object.isContainer && !arrays.has(object) && !this.#isUnusedArguments(object)) this.#add(object.held());
    }
    for (const object of flow.conversions.reached()) this.others.add(object);
    this.#add(flow.thrown);
  }

  readonly #arguments = new Set<AbstractObject>();
  /** The `arguments` of a call that no code asks for. */
  #isUnusedArguments = (object: AbstractObject): boolean =>
    typeof object.origin.at !== "string" && api.isFunctionLike(object.origin.at) && !this.#arguments.has(object);

  readonly visit = (node: ts.Node): void => {
    if (api.isBindingName(node) && !api.isIdentifier(node)) this.#pattern(node);
    else if (api.isIdentifier(node) && node.text === "arguments")
      for (const object of objectsOf(this.known.expression(node))) this.#arguments.add(object);
    if (api.isExpression(node) && !api.isParenthesizedExpression(node)) this.#expression(node);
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
      if (!this.#isAnswered(parent)) this.#add(value);
      else {
        this.receivers.push(value);
        if (isChange(parent)) objectsOf(value).forEach((object) => this.changed.add(object));
      }
    } else if (!this.#isHandedOn(outer, parent)) this.#add(value);
  }

  /** Whether it is an access of an element or of the length, or the call of a method. */
  #isAnswered(access: Access): boolean {
    const { parent } = outermostParenthesized(access);
    if (api.isCallExpression(parent) && parent.expression === access) return methodOf(parent, this.known) !== undefined;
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
  #isStoredIn = (call: ts.CallExpression | ts.NewExpression): boolean =>
    api.isCallExpression(call) && methodOf(call, this.known) !== undefined;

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

/** What an array of numbers with holes gives, and what an access takes as a key: `a[undefined]` is no element. */
const isNumberOrHole = (type: Type): boolean => isNumber(type) || type === "undefined";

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
