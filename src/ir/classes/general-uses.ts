// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The objects that a program uses in a way the struct of a sealed instance does not answer. The analysis
 * (`analysis/object-flow/sealed-layouts.ts`) follows these uses, so its layouts hold for them too; but they look a
 * property up without an access that spells it (`then`, `Symbol.iterator`, `toString`).
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { isStoreTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { PROMISE } from "../analysis/object-flow/built-ins/calls.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isPrimitive, join, type Known, objectsOf, only } from "../analysis/object-flow/known.js";
import { type AbstractObject, SYMBOL } from "../analysis/object-flow/objects.js";
import { canNameSlot } from "../analysis/object-flow/slot-names.js";
import { printedFields } from "../analysis/object-flow/printing.js";
import { codeAround } from "../analysis/object-flow/start-up.js";
import { isPrivateAccess } from "../../shared/private-names.js";
import type { PrivateNames } from "./sealed-private-names.js";

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

/** Whether an ordinary key can be that of a slot: no index, nor `__proto__`, nor (#9530) one that a private name has. */
export const isPlainKey = (key: string): boolean => canNameSlot(key) && !key.startsWith("#");

/** The key that an access of an instance spells; none for one that is computed or {@link isPlainKey} excludes. */
export function spelledKey(node: Access): string | undefined {
  const key = api.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
  if (api.isPrivateIdentifier(key)) return key.text;
  const isSpelled = api.isStringLiteralLike(key) || (api.isPropertyAccessExpression(node) && api.isIdentifier(key));
  return isSpelled && isPlainKey(key.text) ? key.text : undefined;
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
const CALL_OR_APPLY = /^Function\.prototype\.(call|apply)$/;

const pathsOf = (known: Known): string[] =>
  objectsOf(known).flatMap(({ origin, isBuiltIn }) => (isBuiltIn ? [String(origin.at)] : []));
const looksInto = (known: Known): boolean => pathsOf(known).some((path) => LOOKS_INTO.test(path));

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
  has(object: AbstractObject): boolean;
  /** Whether it is an instance or the object of a literal that `+` converts, which `has` does not count. */
  isAddend(object: AbstractObject): boolean;
}

export function generalUses(known: KnownTypes, privateNames: Pick<PrivateNames, "isFixed">): GeneralUses {
  const uses = new Uses(known, privateNames);
  uses.ofObjects();
  for (const source of known.sources) uses.visit(source);
  const { addends } = known.flow.conversions;
  return {
    has: (object) => uses.areAll || uses.found.has(object),
    isAddend: (object) => addends.has(object),
  };
}

/** Whether the object is an instance or that of a literal; `sealed-layouts.ts` says which of them qualify. */
const canBeSealed = (object: AbstractObject, flow: KnownTypes["flow"]): boolean =>
  ["instance", "literal"].some((role) => flow.madeWith(object, role) === object);

/** Whether `instanceof` compares with the function's own `prototype`, and runs no `Symbol.hasInstance`. */
export function comparesPrototypes({ types, open }: Known, { flow }: KnownTypes): boolean {
  const isPlain = (object: AbstractObject): boolean =>
    (object.isBuiltIn || flow.madeWith(object, "function") === object) &&
    [...object.chain()].every((above) => above.names()?.includes(SYMBOL) === false);
  return !open && [...types].every((type) => (typeof type === "string" ? isPrimitive(type) : isPlain(type)));
}

class Uses {
  readonly found = new Set<AbstractObject>();
  /** Something is used so whose value the analysis does not give at a place of its own. */
  areAll = false;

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
    this.#add(only(...flow.conversions.reached((object) => canBeSealed(object, flow))));
    const printed = [...flow.conversions.printed()].filter((object) => canBeSealed(object, flow));
    this.#add(only(...printed.filter((object) => !printedFields(object))));
  }

  readonly visit = (node: ts.Node): void => {
    if (api.isPropertyAccessExpression(node) || api.isElementAccessExpression(node)) this.#access(node);
    else if (api.isBinaryExpression(node)) this.#binary(node);
    else if (api.isCallExpression(node) || api.isNewExpression(node)) this.#call(node);
    else if (api.isForOfStatement(node)) {
      this.#addAt(node.expression);
      const { awaitModifier, initializer } = node;
      this.areAll ||= awaitModifier !== undefined || isPatternLiteral(initializer);
    } else if (api.isSpreadElement(node) || api.isAwaitExpression(node) || api.isWithStatement(node))
      this.#addAt(node.expression);
    else if (api.isYieldExpression(node) && node.asteriskToken) this.#addAt(node.expression);
    else if (api.isObjectBindingPattern(node) || api.isArrayBindingPattern(node)) this.#pattern(node);
    api.forEachChild(node, this.visit);
  };

  #access(node: Access): void {
    if (node.expression.kind === api.SyntaxKind.SuperKeyword) this.#superAccess(node);
    else if (spelledKey(node) === undefined || (isPrivateAccess(node) && !this.privateNames.isFixed(node.name)))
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
    if (kind === api.SyntaxKind.EqualsToken && isPatternLiteral(left)) {
      this.#addAt(right);
      this.areAll ||= hasInnerPattern(left);
    }
    if (api.isPrivateIdentifier(left)) this.#addAt(right);
    if (kind === api.SyntaxKind.InstanceOfKeyword && !comparesPrototypes(this.known.expression(right), this.known))
      this.#addAt(left);
  }

  #pattern(node: ts.BindingPattern): void {
    const { parent } = node;
    if (api.isParameter(parent)) {
      const { contexts, functions } = this.known.flow;
      const index = parent.parent.parameters.indexOf(parent);
      contexts.each(parent.parent, () => this.#add(functions.activation(parent.parent).parameters[index]!));
      this.#addAt(parent.initializer);
    } else if (api.isVariableDeclaration(parent) && parent.initializer) this.#addAt(parent.initializer);
    else this.areAll = true;
  }

  #call(node: ts.CallExpression | ts.NewExpression): void {
    const callee = skipOuterExpressions(node.expression);
    const args = (node.arguments ?? []).map((argument) =>
      this.known.expression(api.isSpreadElement(argument) ? argument.expression : argument),
    );
    if (callee.kind === api.SyntaxKind.ImportKeyword) args.forEach((value) => this.#add(value));
    const called = this.known.expression(callee);
    const paths = pathsOf(called);
    if (paths.length === 0 && !called.open) return;
    const access = api.isPropertyAccessExpression(callee) || api.isElementAccessExpression(callee) ? callee : undefined;
    const receiver = access ? this.known.expression(access.expression) : only();
    // An object without the property has no part in the call, as in `typeof x === "string" && x.startsWith("a")`.
    const key = access && spelledKey(access);
    this.#add(key === undefined ? receiver : only(...objectsOf(receiver).filter((object) => object.canHave(key))));
    // What a built-in calls back gets values that no expression has.
    this.areAll ||= args.some(looksInto) || (paths.includes("Function.prototype.bind") && looksInto(receiver));
    const isPassedOn = paths.some((path) => CALL_OR_APPLY.test(path)) && pathsOf(receiver).length > 0;
    if (isPassedOn && args[0]) this.#add(args[0]);
    if (!looksInto(called) && !(isPassedOn && looksInto(receiver))) return;
    for (const value of args) {
      this.#add(value);
      for (const object of objectsOf(value)) if (object.isIterable) this.#add(object.held());
    }
  }
}
