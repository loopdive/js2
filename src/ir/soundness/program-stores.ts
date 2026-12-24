// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9019) What a program stores under each property name, and which methods it calls or takes, by names alone: a type may
 * lie about the object, so no question here rests on one.
 */
import {
  isDeleteOperand,
  isStoreTarget,
  outermostParenthesized,
  skipOuterExpressions,
  storedValue,
} from "../../shared/binding-writes.js";
import { isStaticElement } from "../../shared/class-syntax.js";
import { objectLiteralDataPropertyName } from "../../shared/property-key-fold.js";
import { isAmbientDeclaration } from "../../shared/ambient-declarations.js";
import { forEachChild, ts } from "../../ts-api.js";

/** A value that is stored; `undefined` for one the program does not spell. */
export type Store = ts.Expression | ts.MethodDeclaration | undefined;

export interface ProgramStores {
  /** Every store to a property `name`, of any object. */
  readonly storesTo: (name: string) => readonly Store[];
  /** Every call `o.name(…)`, or `undefined` where the program takes the function without calling it. */
  readonly callsOf: (name: string) => readonly ts.CallExpression[] | undefined;
  /** Every method runs on an object of its class. */
  readonly keepsReceivers: boolean;
  /** The keys of the stores and calls `o[key]`. One that is no number may be any name. */
  readonly keys: readonly ts.Expression[];
  /** The other reads `o[key]`, which may take a method, or a function of the library that stores. */
  readonly elementReads: readonly ts.ElementAccessExpression[];
  /** What the object literals spread: its properties may have any name. */
  readonly spreads: readonly ts.Expression[];
}

/** A program that names one of these may store or call by a route that no name shows. */
const HIDDEN_ROUTES: ReadonlySet<string> = new Set([
  ...["__proto__", "prototype", "constructor", "Reflect", "Proxy", "globalThis", "eval", "Function"],
  ...["__defineGetter__", "__defineSetter__"],
]);
/** What may be read from `Object`: the other functions store or hand out a prototype. */
const HARMLESS_OF_OBJECT: ReadonlySet<string> = new Set([
  ...["keys", "getOwnPropertyNames", "getOwnPropertySymbols", "hasOwn", "is", "values", "entries"],
  ...["freeze", "isFrozen", "seal", "isSealed", "preventExtensions", "isExtensible"],
]);
/** Of those, the ones that hand out the methods of an object. */
const VALUES_OF_OBJECT: ReadonlySet<string> = new Set(["values", "entries"]);
const RECEIVER_CHANGES: ReadonlySet<string> = new Set(["call", "apply", "bind"]);
/** The language and the library call these. */
const CALLED_BY_LANGUAGE: ReadonlySet<string> = new Set([
  ...["toString", "valueOf", "toJSON", "then", "next", "return", "throw", "constructor"],
]);

/** What `sources` store, or `undefined` where a store may have a name that is not known. */
export function programStores(sources: readonly ts.SourceFile[]): ProgramStores | undefined {
  const stores = new Map<string, Store[]>();
  const calls = new Map<string, ts.CallExpression[]>();
  const taken = new Set<string>();
  const methods = new Set<string>();
  const keys: ts.Expression[] = [];
  const elementReads: ts.ElementAccessExpression[] = [];
  const spreads: ts.Expression[] = [];
  let keepsReceivers = true;
  let handsOutMethods = false;
  const store = (name: string | undefined, value: Store): boolean => {
    if (name === undefined) return false;
    const known = stores.get(name);
    if (known) known.push(value);
    else stores.set(name, [value]);
    return true;
  };
  const take = (name: string | undefined): boolean => name !== undefined && taken.add(name) !== undefined;
  /** Whether every store at and below `node` is known. */
  const isKnown = (node: ts.Node): boolean => {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return true;
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return true;
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && HIDDEN_ROUTES.has(node.text)) return false;
    if (ts.isIdentifier(node) && node.text === "Object" && !isHarmlessObject(node)) return false;
    return isOwnKnown(node) && forEachChild(node, (child) => !isKnown(child)) !== true;
  };
  const isHarmlessObject = ({ parent }: ts.Identifier): boolean => {
    if (!ts.isPropertyAccessExpression(parent) || !HARMLESS_OF_OBJECT.has(parent.name.text)) return false;
    if (VALUES_OF_OBJECT.has(parent.name.text)) handsOutMethods = true;
    return true;
  };
  const isOwnKnown = (node: ts.Node): boolean => {
    if (ts.isSpreadAssignment(node) && !isStoreTarget(node.parent)) spreads.push(node.expression);
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      if (isStoreTarget(node.parent)) return take(nameOf(node.name));
      return store(nameOf(node.name), ts.isPropertyAssignment(node) ? node.initializer : node.name);
    }
    if (ts.isPropertyDeclaration(node)) return storeField(node);
    if (ts.isMethodDeclaration(node)) {
      if (!node.body) return true;
      const name = nameOf(node.name);
      if (name !== undefined) methods.add(name);
      return store(name, node);
    }
    if (ts.isAccessor(node)) return store(nameOf(node.name), undefined);
    if (ts.isParameterPropertyDeclaration(node, node.parent))
      return store(nameOf(node.name as ts.Identifier), undefined);
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      // The rest is another object with the same methods.
      if (node.dotDotDotToken) keepsReceivers = false;
      return node.dotDotDotToken !== undefined || take(nameOf(node.propertyName ?? (node.name as ts.Identifier)));
    }
    if (ts.isPropertyAccessExpression(node)) return access(node, node.name.text);
    if (ts.isElementAccessExpression(node)) return element(node);
    return true;
  };
  /** A field without an initializer is `undefined` until its constructor stores, which only the constructor may see. */
  const storeField = (field: ts.PropertyDeclaration): boolean =>
    isAmbientDeclaration(field) ||
    (!field.initializer && !field.questionToken && isSetByConstructor(field)) ||
    store(nameOf(field.name), field.initializer);
  const access = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression, name: string): boolean => {
    if (RECEIVER_CHANGES.has(name)) keepsReceivers = false;
    const { parent } = node;
    if (ts.isCallExpression(parent) && parent.expression === node) {
      const known = calls.get(name);
      if (known) known.push(parent);
      else calls.set(name, [parent]);
      return true;
    }
    if (isStoreTarget(node) || isDeleteOperand(node)) return store(name, ownStoredValue(node));
    return take(name);
  };
  const element = (node: ts.ElementAccessExpression): boolean => {
    const key = skipOuterExpressions(node.argumentExpression);
    if (ts.isStringLiteralLike(key)) return access(node, key.text);
    const isCalled = ts.isCallExpression(node.parent) && node.parent.expression === node;
    if (isCalled || isStoreTarget(node) || isDeleteOperand(node)) keys.push(node.argumentExpression);
    else elementReads.push(node);
    return true;
  };
  if (!sources.every(isKnown)) return undefined;
  const isTaken = (name: string): boolean => handsOutMethods || taken.has(name);
  return {
    storesTo: (name) => stores.get(name) ?? [],
    callsOf: (name) => (isTaken(name) || CALLED_BY_LANGUAGE.has(name) ? undefined : (calls.get(name) ?? [])),
    keepsReceivers: keepsReceivers && ![...methods].some(isTaken),
    keys,
    elementReads,
    spreads,
  };
}

/** The value the program spells for a store: none for a part of a pattern, the head of a loop or `delete`. */
function ownStoredValue(target: ts.Expression): ts.Expression | undefined {
  const { parent: use } = outermostParenthesized(target);
  // `[o.x = 1] = values` stores what the pattern takes, not only the default.
  return ts.isBinaryExpression(use) && isStoreTarget(use) ? undefined : storedValue(target);
}

/** The name of a member; `undefined` for a computed one. */
const nameOf = (name: ts.PropertyName): string | undefined =>
  ts.isPrivateIdentifier(name) ? name.text : (objectLiteralDataPropertyName(name) ?? undefined);

/** The constructor stores `this.field = …` as a statement it always reaches, and uses `this` for nothing else. */
function isSetByConstructor(field: ts.PropertyDeclaration): boolean {
  const maker = field.parent.members.find(ts.isConstructorDeclaration);
  if (!maker?.body || isStaticElement(field)) return false;
  const isOwnStore = (statement: ts.Statement): boolean => {
    if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) return false;
    const { left, operatorToken } = statement.expression;
    return (
      operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(left) &&
      left.expression.kind === ts.SyntaxKind.ThisKeyword &&
      left.name.text === nameOf(field.name)
    );
  };
  const mayLeaveUnset = (node: ts.Node): boolean =>
    ts.isReturnStatement(node) ||
    (node.kind === ts.SyntaxKind.ThisKeyword && !isStoredField(node.parent)) ||
    forEachChild(node, mayLeaveUnset) === true;
  const isStoredField = (node: ts.Node): boolean => ts.isPropertyAccessExpression(node) && isStoreTarget(node);
  return maker.body.statements.some(isOwnStore) && !mayLeaveUnset(maker.body);
}
