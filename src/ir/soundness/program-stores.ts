// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9019) What a program stores under each property name, and how it calls and constructs, by names alone: a type may
 * lie about the object, so no question here rests on one.
 */
import {
  assignedValue,
  isAssignmentOperator,
  isDeleteOperand,
  isStoreTarget,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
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
}

/** A program that names one of these may store or call by a route that no name shows. */
const HIDDEN_ROUTES: ReadonlySet<string> = new Set([
  ...["assign", "defineProperty", "defineProperties", "setPrototypeOf", "__proto__", "prototype", "Reflect", "Proxy"],
  ...["eval", "Function", "__defineGetter__", "__defineSetter__"],
]);
const RECEIVER_CHANGES: ReadonlySet<string> = new Set(["call", "apply", "bind"]);
/** The language and the library call these. */
const CALLED_BY_LANGUAGE: ReadonlySet<string> = new Set([
  ...["toString", "valueOf", "toJSON", "then", "next", "return", "throw", "constructor"],
]);

/** What `sources` store, or `undefined` where a store may have a name that is not known. */
export function programStores(sources: readonly ts.SourceFile[]): ProgramStores | undefined {
  const stores = new Map<string, Store[]>();
  const calls = new Map<string, ts.CallExpression[]>();
  const taken = new Set<string>(CALLED_BY_LANGUAGE);
  const methods = new Set<string>();
  const keys: ts.Expression[] = [];
  let keepsReceivers = true;
  const store = (name: string | undefined, value: Store): boolean => {
    if (name === undefined) return false;
    const known = stores.get(name);
    if (known) known.push(value);
    else stores.set(name, [value]);
    return true;
  };
  /** Whether every store at and below `node` is known. */
  const isKnown = (node: ts.Node): boolean => {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return true;
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return true;
    if (ts.isIdentifier(node) && HIDDEN_ROUTES.has(node.text)) return false;
    return isOwnKnown(node) && forEachChild(node, (child) => !isKnown(child)) !== true;
  };
  const isOwnKnown = (node: ts.Node): boolean => {
    if (ts.isPropertyAssignment(node)) return store(nameOf(node.name), node.initializer);
    if (ts.isShorthandPropertyAssignment(node)) return store(node.name.text, node.name);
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
      const name = nameOf(node.propertyName ?? (node.name as ts.Identifier));
      if (name !== undefined) taken.add(name);
      return node.dotDotDotToken !== undefined || name !== undefined;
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
    // `[o.x = 1] = values` stores what the pattern takes, not only the default.
    if (isAssignment(parent) && parent.left === node && !isStoreTarget(parent))
      return store(name, parent.operatorToken.kind === ts.SyntaxKind.EqualsToken ? assignedValue(parent) : parent);
    if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && isUpdate(parent))
      return store(name, parent);
    // A pattern, the head of a loop, `delete`.
    if (isStoreTarget(node) || isDeleteOperand(node)) return store(name, undefined);
    taken.add(name);
    return true;
  };
  const element = (node: ts.ElementAccessExpression): boolean => {
    const key = skipOuterExpressions(node.argumentExpression);
    if (ts.isStringLiteralLike(key)) return !HIDDEN_ROUTES.has(key.text) && access(node, key.text);
    const isCalled = ts.isCallExpression(node.parent) && node.parent.expression === node;
    if (isCalled || isStoreTarget(node) || isDeleteOperand(node)) keys.push(node.argumentExpression);
    return true;
  };
  if (!sources.every(isKnown)) return undefined;
  if ([...methods].some((name) => taken.has(name) && !CALLED_BY_LANGUAGE.has(name))) keepsReceivers = false;
  return {
    storesTo: (name) => stores.get(name) ?? [],
    callsOf: (name) => (taken.has(name) ? undefined : (calls.get(name) ?? [])),
    keepsReceivers,
    keys,
  };
}

const isAssignment = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind);
const isUpdate = ({ operator }: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): boolean =>
  operator === ts.SyntaxKind.PlusPlusToken || operator === ts.SyntaxKind.MinusMinusToken;

/** The name of a member; `undefined` for a computed one. */
function nameOf(name: ts.PropertyName): string | undefined {
  if (
    ts.isIdentifier(name) ||
    ts.isPrivateIdentifier(name) ||
    ts.isStringLiteralLike(name) ||
    ts.isNumericLiteral(name)
  )
    return name.text;
  return ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression) ? name.expression.text : undefined;
}

/** The constructor stores `this.field = …` as a statement of its own, and uses `this` for nothing else. */
function isSetByConstructor(field: ts.PropertyDeclaration): boolean {
  const maker = field.parent.members.find(ts.isConstructorDeclaration);
  if (!maker?.body) return false;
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
  const hidesThis = (node: ts.Node): boolean =>
    (node.kind === ts.SyntaxKind.ThisKeyword && !isStoredField(node.parent)) || forEachChild(node, hidesThis) === true;
  const isStoredField = (node: ts.Node): boolean => ts.isPropertyAccessExpression(node) && isStoreTarget(node);
  return maker.body.statements.some(isOwnStore) && !hidesThis(maker.body);
}
