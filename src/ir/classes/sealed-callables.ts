// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9045) The functions of a program with sealed constructors that can have a body of their own for direct calls, with
 * what reaches them over all of their calls. (#9117) A function object that a helper makes for each of its calls has a
 * body for each: one text is then several functions, told apart by the call.
 */
import { identifierWritesOf } from "../../shared/binding-writes.js";
import type { ts } from "../../ts-api.js";
import { bodyReferencesOwnThis } from "../../shared/body-references-own-this.js";
import { findConstructorImplementation, isTopLevelClass } from "../../shared/class-syntax.js";
import { ts as api } from "../../ts-api.js";
import { isInside } from "../analysis/loop-shape.js";
import type { Context } from "../analysis/object-flow/contexts.js";
import type { Activation } from "../analysis/object-flow/functions.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { join, type Known, only } from "../analysis/object-flow/known.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { FieldType, SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import { isSuperCall } from "../objects/super-syntax.js";
import type { SealedCall } from "./sealed-invocations.js";

/** (#9150) A constructor or method of a class too: `codeOf` a class is its constructor. */
export type SealedFunction = (ts.FunctionExpression | ts.FunctionDeclaration | ClassCode) & { readonly body: ts.Block };
type ClassCode = ts.MethodDeclaration | ts.ConstructorDeclaration;

/** The code that a call or `new` of the function or class runs, or undefined for a class without a constructor. */
export const codeOf = (maker: ts.Node): ts.Node | undefined =>
  api.isClassLike(maker) ? findConstructorImplementation(maker) : maker;

/** What a function gets and gives, over all its calls. */
export interface SealedCallable {
  readonly fn: SealedFunction;
  /** The call of a helper that made the function, where the function is told apart from the others with its text. */
  readonly context: Context | undefined;
  /**
   * Whether only direct calls run the body, and the function object keeps one of its own: other functions have the same
   * text, or it hands on more arguments than it names, which the function object has to look for, or (#9150) it is
   * the code of a class, whose unit takes and gives dynamic values.
   */
  readonly isApart: boolean;
  /** Its `this`, where its code reads it: an object in every call. */
  readonly self: FieldType | undefined;
  /** Those it names, as the calls give them before a default, and then the arguments without a name that it hands on. */
  readonly parameters: readonly FieldType[];
  /** Undefined where the function gives no value. */
  readonly result: FieldType | undefined;
}

export type Callables = (made: AbstractObject) => SealedCallable | undefined;

/** `callAt`: the direct call that `call` is in the current context. */
export function sealedCallables(
  known: KnownTypes,
  { typeOfValue }: Pick<SealedLayouts, "typeOfValue">,
  receivesObject: (fn: ts.Node) => boolean,
  callAt: (call: ts.CallExpression) => SealedCall | undefined,
): Callables {
  const { contexts, functions } = known.flow;
  const found = new Map<AbstractObject, SealedCallable | undefined>();

  /** What the function hands on with `f.apply(…, arguments)`, or undefined where it uses `arguments` otherwise. */
  const handedOn = (fn: SealedFunction): readonly Known[] | undefined => {
    const uses = ownNodesOf(fn.body, isArguments);
    if (uses.length === 0) return [];
    // In sloppy code a store in a parameter shows in `arguments`.
    const names = new Set(fn.parameters.map(({ name }) => (name as ts.Identifier).text));
    if (nodesOf(fn.body, (node) => identifierWritesOf(node).some(({ target }) => names.has(target.text))).length > 0)
      return undefined;
    const calls = uses.map(({ parent }) => (api.isCallExpression(parent) ? callAt(parent) : undefined));
    if (!calls.every((call) => call?.args === "own")) return undefined;
    const { listed, more } = known.flow.spread(only(functions.activation(fn).all), fn);
    const taken = calls.flatMap((call) => call!.targets.map(({ callable }) => callable.parameters.length));
    return more ? undefined : listed.slice(0, Math.max(...taken));
  };

  const describe = (fn: SealedFunction, context: Context | undefined): SealedCallable | undefined => {
    const passed = handedOn(fn);
    if (!passed) return undefined;
    const isApart = isAlwaysApart(fn, context) || passed.length > fn.parameters.length;
    if (!canRunDirectly(fn, isApart, receivesObject)) return undefined;
    const entering = (part: (activation: Activation) => Known): Known =>
      join(...contexts.each(fn, () => part(functions.activation(fn))));
    const result = known.declared(fn);
    const named = fn.parameters.map((parameter, index) =>
      parameter.initializer ? entering(({ parameters }) => parameters[index]!) : known.declared(parameter),
    );
    return {
      fn,
      context,
      isApart,
      self: readsThis(fn) ? typeOfValue(entering((activation) => activation.self)) : undefined,
      parameters: [...named, ...passed.slice(named.length)].map(typeOfValue),
      result: isNothing(result) ? undefined : typeOfValue(result),
    };
  };

  return (made) => {
    if (found.has(made)) return found.get(made);
    found.set(made, undefined); // for a function that hands its arguments on to itself
    const { context } = made.origin;
    const fn = codeOf(made.origin.at as ts.Node);
    if (fn && isTypable(fn, known))
      found.set(
        made,
        contexts.within(context, () => describe(fn, context)),
      );
    return found.get(made);
  };
}

/** Whether the function has a body for direct calls whatever other functions have: it does not use its `arguments`. */
export function hasPlainBody(
  made: AbstractObject,
  known: KnownTypes,
  receivesObject: (fn: ts.Node) => boolean,
): boolean {
  const { context } = made.origin;
  const fn = codeOf(made.origin.at as ts.Node);
  if (!fn || !isTypable(fn, known) || ownNodesOf(fn.body, isArguments).length > 0) return false;
  const canRun = (): boolean => canRunDirectly(fn, isAlwaysApart(fn, context), receivesObject);
  return known.flow.contexts.within(context, canRun);
}

/** Whether a function that ends with `result` gives no value: undefined, or it always throws. */
export const isNothing = ({ types, open }: Known): boolean => !open && [...types].every((type) => type === "undefined");

const canRunDirectly = (fn: SealedFunction, isApart: boolean, receivesObject: (fn: ts.Node) => boolean): boolean =>
  (!readsThis(fn) || receivesObject(fn)) && !(isApart && makesFunctions(fn));

/** Whether the body for direct calls is never the function object's. */
const isAlwaysApart = (fn: SealedFunction, context: Context | undefined): boolean =>
  context !== undefined || !hasNoOwnScope(fn);

const readsThis = (fn: SealedFunction): boolean => bodyReferencesOwnThis(fn.body) || leadingSuper(fn) !== undefined;

/** Whether the code holds a function or class, which each of several bodies with this text would have to make. */
const makesFunctions = ({ body }: SealedFunction): boolean => nodesOf(body, isFunctionOrClass).length > 0;

const isFunctionOrClass = (node: ts.Node): boolean => api.isFunctionLike(node) || api.isClassLike(node);

const isArguments = (node: ts.Node): boolean => api.isIdentifier(node) && node.text === "arguments";

/**
 * Whether the function's body can be one of its own: it takes its parameters as they come, closes over nothing but the
 * top level's names, and does not look at how it was called.
 */
function isTypable(fn: ts.Node, known: KnownTypes): fn is SealedFunction {
  return (
    (hasNoOwnScope(fn) || isClassCode(fn)) &&
    !fn.asteriskToken &&
    !fn.modifiers?.length &&
    fn.parameters.every(
      (parameter) =>
        api.isIdentifier(parameter.name) &&
        !parameter.dotDotDotToken &&
        !parameter.modifiers?.length &&
        hasPlainDefault(parameter, fn, known),
    ) &&
    ownNodesOf(fn.body, looksAtItsCall).length === 0 &&
    [...fn.parameters, fn.body].every(
      (code) => nodesOf(code, (node) => api.isIdentifier(node) && isFromAround(node, fn, known)).length === 0,
    )
  );
}

/**
 * Whether the default of the parameter, if it has one, only needs the names of the top level and the parameters before
 * it, and stores in none.
 */
function hasPlainDefault(
  { initializer, pos }: ts.ParameterDeclaration,
  fn: SealedFunction,
  known: KnownTypes,
): boolean {
  if (!initializer) return true;
  const isPending = (name: ts.Identifier): boolean => {
    const declaration = known.declarationOf(name);
    return declaration !== undefined && isInside(declaration, fn) && declaration.pos >= pos;
  };
  const needsMore = (node: ts.Node): boolean =>
    isFunctionOrClass(node) ||
    node.kind === api.SyntaxKind.ThisKeyword ||
    isSuper(node) ||
    looksAtItsCall(node) ||
    isArguments(node) ||
    identifierWritesOf(node).length > 0 ||
    (api.isIdentifier(node) && isPending(node));
  return nodesOf(initializer, needsMore).length === 0;
}

/** Whether no name belongs to the function alone, as that of a function expression, and no call around makes it. */
const hasNoOwnScope = (fn: ts.Node): fn is SealedFunction =>
  api.isFunctionExpression(fn) ? !fn.name : api.isFunctionDeclaration(fn) && !!fn.body && api.isSourceFile(fn.parent);

const isClassCode = (fn: ts.Node): fn is ClassCode & { readonly body: ts.Block } =>
  (api.isMethodDeclaration(fn) || api.isConstructorDeclaration(fn)) &&
  fn.body !== undefined &&
  isTopLevelClass(fn.parent) &&
  [...fn.parameters, fn.body].every((code) => nodesOf(code, api.isPrivateIdentifier).length === 0) &&
  nodesOf(fn.body, isSuper).every(({ parent }) => parent === leadingSuper(fn));

const isSuper = ({ kind }: ts.Node): boolean => kind === api.SyntaxKind.SuperKeyword;

/** The `super(…)` that a constructor starts with, where nothing can see that there is no `this` before it. */
function leadingSuper({ body }: Pick<ts.FunctionLikeDeclaration, "body">): ts.CallExpression | undefined {
  const [first] = body && api.isBlock(body) ? body.statements : [];
  const call = first && api.isExpressionStatement(first) ? first.expression : undefined;
  const isPlain = (argument: ts.Expression): boolean =>
    !api.isSpreadElement(argument) && !bodyReferencesOwnThis(argument);
  return call && isSuperCall(call) && call.arguments.every(isPlain) ? call : undefined;
}

/** Whether the name is bound outside the function by code that can run more than once, or only for a part of the file. */
function isFromAround(name: ts.Identifier, fn: ts.Node, known: KnownTypes): boolean {
  const declaration = known.declarationOf(name);
  if (!declaration || isInside(declaration, fn)) return false;
  const isOwnName = api.isFunctionExpression(declaration) || api.isClassExpression(declaration);
  const isCaught = api.findAncestor(declaration, api.isCatchClause) !== undefined;
  return isOwnName || isCaught || !known.isAtTop(declaration);
}

const looksAtItsCall = (node: ts.Node): boolean =>
  api.isMetaProperty(node) || (api.isIdentifier(node) && node.text === "eval");

/** Every such node in the code, but none behind a node that `isApart`. */
function nodesOf(
  code: ts.Node,
  isSuch: (node: ts.Node) => boolean,
  isApart: (node: ts.Node) => boolean = () => false,
): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (isSuch(node)) found.push(node);
    if (!isApart(node)) api.forEachChild(node, visit);
  };
  visit(code);
  return found;
}

/** The same in the code itself and in the arrow functions in it, which share its `this` and its `arguments`. */
const ownNodesOf = (code: ts.Node, isSuch: (node: ts.Node) => boolean): ts.Node[] =>
  nodesOf(code, isSuch, (node) => api.isFunctionLike(node) && !api.isArrowFunction(node));
