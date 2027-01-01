// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The objects that a program uses in a way the struct of a sealed instance does not answer. The analysis
 * (`analysis/object-flow/sealed-layouts.ts`) follows these uses, so its layouts hold for them too; but they look a
 * property up without an access that spells it (`then`, `Symbol.iterator`, `toString`).
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { isStoreTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { isInside } from "../analysis/loop-shape.js";
import { PROMISE } from "../analysis/object-flow/built-ins/calls.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNullish, isPrimitive, join, type Known, objectsOf, only, onlyHolds } from "../analysis/object-flow/known.js";
import {
  type AbstractObject,
  canNameSlot,
  type Key,
  meansOnlyElements,
  SYMBOL,
} from "../analysis/object-flow/objects.js";
import { partKey, spelledName, takenApart } from "../analysis/object-flow/pattern-parts.js";
import { type Access, isAccess, isFunction } from "../analysis/object-flow/source-index.js";
import { printedFields } from "../analysis/object-flow/printing.js";
import { ownNames } from "../analysis/object-flow/sealed-layouts.js";
import { codeAround } from "../analysis/object-flow/start-up.js";
import { isPrivateAccess } from "../../shared/private-names.js";
import { isUnusedClass } from "./local-classes.js";
import { inheritedValue } from "./sealed-constructors.js";
import type { PrivateNames } from "./sealed-private-names.js";

/** The key that an access of an instance spells; none for one that is computed or {@link spelledName} excludes. */
export function spelledKey(node: Access): string | undefined {
  const key = api.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
  if (api.isPrivateIdentifier(key)) return key.text;
  const isName = api.isPropertyAccessExpression(node) || api.isStringLiteralLike(key);
  return isName ? spelledName(key) : undefined;
}

/** What values that are no texts spell as keys. */
const NO_TEXTS: ReadonlySet<Key> = new Set(["undefined", "null", "true", "false"]);

/**
 * (#10719) The keys that the access can have, where the source tells all of them and an instance can have a place for each.
 * (#10941) Several have to be texts: the access compares its key with their texts.
 */
export function namesOf(node: Access, known: KnownTypes): readonly string[] | undefined {
  const spelled = spelledKey(node);
  if (spelled !== undefined) return [spelled];
  const keys = api.isElementAccessExpression(node) ? known.keysOf(node) : [];
  const canTell = keys.length === 1 || (keys.length > 1 && !keys.some((key) => NO_TEXTS.has(key)));
  const areNames = canTell && keys.every((key) => typeof key === "string" && canNameSlot(key));
  return areNames ? (keys as readonly string[]) : undefined;
}

/** (#10751) With how many names all computed reads of a program compare their keys at most: the code has a place for each. */
const MOST_COMPARED = 300;

/**
 * Whether a struct answers the access: it has a known name, or (#10187) it only means elements, those of arrays among others
 * (`indexed-instances.ts`), or (#10751) it reads those and what else its key names. An object that code indexes on
 * purpose is better off without a struct.
 */
function isAnswered(node: Access, known: KnownTypes, compare: (names: readonly string[]) => boolean): boolean {
  if (namesOf(node, known)) return true;
  if (!api.isElementAccessExpression(node)) return false;
  const keys = known.keysOf(node);
  const receivers = objectsOf(known.expression(node.expression));
  if (keys.length === 0 || !receivers.some(({ isIterable }) => isIterable)) return false;
  if (keys.every(meansOnlyElements)) return true;
  const instances = receivers.filter((object) => known.flow.canBeSealed(object));
  return !isStoreTarget(node) && compare(instances.flatMap(ownNames));
}

/** The function whose `this` and `new.target` the code at `node` means. */
export function functionAround(node: ts.Node): ts.Node | undefined {
  let at = codeAround(node);
  while (at && (!api.isFunctionLike(at) || api.isArrowFunction(at))) at = codeAround(at);
  return at;
}

/** Built-in functions that look at their arguments, although the analysis has no objection to that. */
const LOOKS_INTO =
  /^Array\.isArray$|^Array\.prototype\.concat$|^(Weak)?(Map|Set)$|^Object\.prototype\.(isPrototypeOf|toString|valueOf)$/;
/** (#10751) These keep, look up or compare what they get, and call none of it. */
const CALLS_NO_ARGUMENT =
  /^Array\.prototype\.(at|includes|indexOf|lastIndexOf|pop|push|shift|unshift)$|^(Weak)?(Map|Set)\.prototype\.(add|delete|get|has|set)$/;
const CALL_OR_APPLY = /^Function\.prototype\.(call|apply)$/;

const pathsOf = (known: Known): string[] =>
  objectsOf(known).flatMap(({ origin, isBuiltIn }) => (isBuiltIn ? [String(origin.at)] : []));
const looksInto = (known: Known): boolean => pathsOf(known).some((path) => LOOKS_INTO.test(path));

/** What the arrays among the values hold. */
const heldInLists = (value: Known): Known =>
  join(...objectsOf(value).flatMap((object) => (object.isIterable ? [object.held()] : [])));

const isPatternLiteral = (node: ts.Node): boolean =>
  api.isObjectLiteralExpression(node) || api.isArrayLiteralExpression(node);

/** Whether an assignment pattern holds another one, whose value no expression has. */
function hasInnerPattern(pattern: ts.Expression): boolean {
  const parts = api.isObjectLiteralExpression(pattern)
    ? pattern.properties.flatMap((part) => (api.isPropertyAssignment(part) ? [part.initializer] : []))
    : api.isArrayLiteralExpression(pattern)
      ? pattern.elements.map((part) => (api.isSpreadElement(part) ? part.expression : part))
      : [];
  return parts.some((part) => isPatternLiteral(api.isBinaryExpression(part) ? part.left : skipOuterExpressions(part)));
}

export interface GeneralUses {
  /** Something is used so whose value the analysis does not give at a place of its own. No object or array is a struct then. */
  readonly areAll: boolean;
  has(object: AbstractObject): boolean;
  /** Whether it is an instance or the object of a literal that an operator, a key or a template converts: `has` does not count that. */
  isOperand(object: AbstractObject): boolean;
}

export function generalUses(known: KnownTypes, privateNames: Pick<PrivateNames, "isFixed">): GeneralUses {
  const uses = new Uses(known, privateNames);
  uses.ofObjects();
  for (const source of known.sources) uses.visit(source);
  const converted = known.flow.conversions.becomeText();
  return {
    areAll: uses.areAll,
    has: (object) => uses.areAll || uses.found.has(object),
    isOperand: (object) => converted.has(object),
  };
}

/** Whether `instanceof` compares with the function's own `prototype`, and runs no `Symbol.hasInstance`. */
export function comparesPrototypes({ types, open }: Known, { flow }: KnownTypes): boolean {
  // (#10199) No store makes a `Symbol.hasInstance`, since `Function.prototype` has one that is read-only. A definition does,
  // and one whose key is not spelled counts as one of every property.
  const isUndefined = (object: AbstractObject): boolean =>
    !object.isFixed(SYMBOL) && onlyHolds(object.own(SYMBOL), isNullish);
  const hasNoTest = (above: AbstractObject): boolean =>
    above.isBuiltIn
      ? [above, ...flow.outside.alsoIn(above)].every(isUndefined)
      : above.names()?.includes(SYMBOL) === false;
  const isPlain = (object: AbstractObject): boolean =>
    (object.isBuiltIn || flow.madeWith(object, "function") === object) && [...object.chain()].every(hasNoTest);
  return !open && [...types].every((type) => (typeof type === "string" ? isPrimitive(type) : isPlain(type)));
}

/** A name, a literal, or (#10751) a property of one under another: short, and no function or class stands in it. */
const isShort = (node: ts.Expression): boolean =>
  api.isIdentifier(node) ||
  api.isLiteralExpression(node) ||
  (isAccess(node) &&
    !api.isOptionalChain(node) &&
    isShort(node.expression) &&
    (api.isPropertyAccessExpression(node) || isShort(node.argumentExpression)));

/**
 * (#10199) Whether code can hold the call twice, for structs and for what has a built-in method: its arguments make
 * nothing. Only one of the two runs.
 */
const canStandTwice = (call: ts.Node): boolean =>
  api.isCallExpression(call) && !api.isOptionalChain(call) && call.arguments.every(isShort);

/** Whether the call reaches functions of the language, or ones that the file does not show. */
export const mayCallBuiltIn = (called: Known): boolean => called.open !== undefined || pathsOf(called).length > 0;

class Uses {
  readonly found = new Set<AbstractObject>();
  areAll = false;
  #compared = 0;

  constructor(
    private readonly known: KnownTypes,
    private readonly privateNames: Pick<PrivateNames, "isFixed">,
  ) {}

  #add(value: Known): void {
    for (const object of objectsOf(value)) this.found.add(object);
  }

  #addAt(node: ts.Expression | undefined): void {
    if (node) this.#add(this.known.expression(node));
  }

  /** Uses that show in the objects and not in the code: a prototype, a settled value, an iteration and a conversion. */
  ofObjects(): void {
    const { flow } = this.known;
    for (const object of flow.objects()) {
      this.#add(object.prototypes);
      if (object.name === PROMISE || object.name === "AsyncGenerator") this.#add(object.held());
    }
    this.#add(join(flow.iterators, flow.thenables));
    flow.conversions.collectInspected(this.found, (object) => flow.canBeSealed(object));
    const printed = [...flow.conversions.printed()].filter((object) => flow.canBeSealed(object));
    this.#add(only(...printed.filter((object) => !printedFields(object))));
  }

  readonly visit = (node: ts.Node): void => {
    if (isAccess(node)) this.#access(node);
    else if (api.isBinaryExpression(node)) this.#binary(node);
    else if (api.isCallExpression(node) || api.isNewExpression(node)) this.#call(node);
    else if (api.isForOfStatement(node)) {
      this.#addAt(node.expression);
      const { awaitModifier, initializer } = node;
      this.areAll ||= awaitModifier !== undefined || isPatternLiteral(initializer);
    } else if (api.isSpreadElement(node) || api.isAwaitExpression(node)) this.#addAt(node.expression);
    // (#9759) A name in the body may be a property of the object, and the lookup reads its @@unscopables object.
    else if (api.isWithStatement(node)) this.areAll ||= this.#canRun(node);
    else if (api.isYieldExpression(node) && node.asteriskToken) this.#addAt(node.expression);
    else if (api.isObjectBindingPattern(node) || api.isArrayBindingPattern(node)) this.#pattern(node);
    api.forEachChild(node, this.visit);
  };

  /** A built-in can construct a species without a call in the file. Only ignore patterns in unused ordinary methods. */
  #canRun(node: ts.WithStatement | ts.BindingPattern): boolean {
    const fn = codeAround(node);
    const { flow } = this.known;
    if (!isFunction(fn) || !isInside(node, fn.body!) || flow.functions.isEverReached(fn)) return true;
    if (api.isWithStatement(node)) return false;
    if (!api.isMethodDeclaration(fn) || !api.isIdentifier(fn.name) || fn.modifiers || fn.asteriskToken) return true;
    return !api.isClassLike(fn.parent) || !isUnusedClass(fn.parent, this.known);
  }

  /** Whether another read can compare its key with these. An accessor under a symbol has no name to compare with. */
  #compare = (names: readonly string[]): boolean => {
    this.#compared += names.length;
    return this.#compared <= MOST_COMPARED && !names.includes(SYMBOL);
  };

  #access(node: Access): void {
    if (node.expression.kind === api.SyntaxKind.SuperKeyword) this.#superAccess(node);
    else if (
      isPrivateAccess(node) ? !this.privateNames.isFixed(node.name) : !isAnswered(node, this.known, this.#compare)
    )
      this.#addAt(node.expression);
  }

  /** A store through `super` goes into `this`, and an accessor gets that. Reading anything else does not look at it. */
  #superAccess(node: Access): void {
    const self = this.#selfAt(node);
    const key = spelledKey(node);
    const isPlainRead =
      key !== undefined && !isStoreTarget(node) && !objectsOf(self).some((each) => each.runsCode(key));
    if (!isPlainRead) this.#add(self);
  }

  #selfAt(node: ts.Node): Known {
    const fn = functionAround(node);
    if (!fn) return only();
    const { contexts, functions } = this.known.flow;
    const selves = contexts.each(fn, () => functions.activation(fn).self);
    return only(...selves.flatMap(objectsOf));
  }

  #binary({ left, right, operatorToken: { kind } }: ts.BinaryExpression): void {
    const pattern = kind === api.SyntaxKind.EqualsToken && isPatternLiteral(left);
    if (pattern || api.isPrivateIdentifier(left)) this.#addAt(right);
    this.areAll ||= pattern && hasInnerPattern(left);
    if (kind !== api.SyntaxKind.InstanceOfKeyword) return;
    const target = this.known.expression(right);
    // GetMethod reads the target itself before calling its @@hasInstance with the left operand.
    if (!comparesPrototypes(target, this.known)) this.#add(join(target, this.known.expression(left)));
  }

  #pattern(node: ts.BindingPattern): void {
    const value = takenApart(node, this.known);
    if (!value) this.areAll ||= this.#canRun(node);
    else if (!api.isObjectBindingPattern(node) || node.elements.some((part) => partKey(part) === undefined))
      this.#add(value);
  }

  /** (#10199) Those of the receivers that do not find a function of the file as their method. */
  #givenToBuiltIn(callee: Access, receivers: Known): Known {
    const key = spelledKey(callee);
    if (key === undefined || !canStandTwice(callee.parent)) return receivers;
    const isGiven = (object: AbstractObject): boolean => {
      const method = inheritedValue(object, key, this.known) ?? this.known.flow.read(only(object), key, callee);
      return mayCallBuiltIn(method);
    };
    return only(...objectsOf(receivers).filter(isGiven));
  }

  #call(node: ts.CallExpression | ts.NewExpression): void {
    const callee = skipOuterExpressions(node.expression);
    const args = (node.arguments ?? []).map((argument) =>
      this.known.expression(api.isSpreadElement(argument) ? argument.expression : argument),
    );
    if (callee.kind === api.SyntaxKind.ImportKeyword) args.forEach((value) => this.#add(value));
    const called = this.known.expression(callee);
    const paths = pathsOf(called);
    if (!mayCallBuiltIn(called)) return;
    const self = isAccess(callee);
    const receiver = self ? this.known.expression(callee.expression) : only();
    this.#add(self ? this.#givenToBuiltIn(callee, receiver) : receiver);
    const isPassedOn = paths.some((path) => CALL_OR_APPLY.test(path)) && pathsOf(receiver).length > 0;
    const callsNoArgument = !called.open && paths.every((path) => CALLS_NO_ARGUMENT.test(path));
    // What a built-in calls back gets values that no expression has.
    const isTakenApart = isPassedOn || node.arguments?.some(api.isSpreadElement);
    const passed = isTakenApart ? [...args, ...args.map(heldInLists)] : args;
    this.areAll ||=
      (!callsNoArgument && passed.some(looksInto)) ||
      (paths.includes("Function.prototype.bind") && looksInto(receiver));
    if (isPassedOn && args[0]) this.#add(args[0]);
    if (!looksInto(called) && !(isPassedOn && looksInto(receiver))) return;
    // (#10719) An instance is no array, and answers that.
    if (paths.every((path) => path === "Array.isArray") && !called.open) {
      this.#add(only(...args.flatMap(objectsOf).filter((object) => !this.known.flow.canBeSealed(object))));
      return;
    }
    for (const value of args) this.#add(join(value, heldInLists(value)));
  }
}
