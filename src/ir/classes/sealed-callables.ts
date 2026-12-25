// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9045) The functions of a program with sealed constructors that can have a body of their own for direct calls, with
 * what reaches them over all of their calls. (#9117) A function object that a helper makes for each of its calls has a
 * body for each: one text is then several functions, told apart by the call.
 */
import { identifierWritesOf } from "../../shared/binding-writes.js";
import type { ts } from "../../ts-api.js";
import { bodyReferencesOwnThis } from "../../shared/body-references-own-this.js";
import { ts as api } from "../../ts-api.js";
import { isInside } from "../analysis/loop-shape.js";
import type { Context } from "../analysis/object-flow/contexts.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { join, type Known, only } from "../analysis/object-flow/known.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { FieldType, SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import { partKey, takenApart } from "./pattern-parts.js";
import { codeOf, isPlainClass } from "./sealed-classes.js";
import type { SealedCall } from "./sealed-invocations.js";

export type SealedFunction = (
  | ts.FunctionExpression
  | ts.FunctionDeclaration
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
) & { readonly body: ts.Block };

/** What a function gets and gives, over all its calls. */
export interface SealedCallable {
  readonly fn: SealedFunction;
  /** The call of a helper that made the function, where the function is told apart from the others with its text. */
  readonly context: Context | undefined;
  /**
   * Whether only direct calls run the body, and the function object keeps one of its own: other functions have the same
   * text, or it hands on more arguments than it names, which the function object has to look for.
   */
  readonly isApart: boolean;
  /** Its `this`, where its code reads it: an object in every call. */
  readonly self: FieldType | undefined;
  /** Those it names, and after them the arguments without a name that it hands on. */
  readonly parameters: readonly FieldType[];
  /** Undefined where the function gives no value. */
  readonly result: FieldType | undefined;
}

/** The body that a direct call of the function object runs, or `new` of a class. */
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
    const names = new Set(fn.parameters.flatMap(({ name }) => (api.isIdentifier(name) ? name.text : [])));
    if (nodesOf(fn.body, (node) => identifierWritesOf(node).some(({ target }) => names.has(target.text))).length > 0)
      return undefined;
    const calls = uses.map(({ parent }) => (api.isCallExpression(parent) ? callAt(parent) : undefined));
    if (!calls.every((call) => call?.args === "own")) return undefined;
    const { listed, more } = known.flow.spread(only(functions.activation(fn).all), fn);
    const taken = calls.flatMap((call) => call!.targets.map(({ callable }) => callable.parameters.length));
    return more ? undefined : listed.slice(0, Math.max(...taken));
  };

  const describe = (fn: SealedFunction, context: Context | undefined): SealedCallable | undefined => {
    if (!hasProperThis(fn, receivesObject)) return undefined;
    const passed = handedOn(fn);
    if (!passed) return undefined;
    const isApart = context !== undefined || passed.length > fn.parameters.length;
    if (isApart && makesFunctions(fn)) return undefined;
    const self = (): Known => join(...contexts.each(fn, () => functions.activation(fn).self));
    const result = known.declared(fn);
    const isNothing = !result.open && result.types.size === 1 && result.types.has("undefined");
    const named = fn.parameters.map((parameter) =>
      api.isIdentifier(parameter.name) ? known.declared(parameter) : takenApart(parameter.name, known)!,
    );
    return {
      fn,
      context,
      isApart,
      self: readsThis(fn) ? typeOfValue(self()) : undefined,
      parameters: [...named, ...passed.slice(named.length)].map(typeOfValue),
      result: isNothing ? undefined : typeOfValue(result),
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

/** Whether the code of `made` has a body for direct calls whatever other functions have: it does not use its `arguments`. */
export function hasPlainBody(
  { origin: { at, context } }: AbstractObject,
  known: KnownTypes,
  receivesObject: (fn: ts.Node) => boolean,
): boolean {
  const fn = codeOf(at as ts.Node);
  if (!fn || !isTypable(fn, known) || ownNodesOf(fn.body, isArguments).length > 0) return false;
  return (
    !(context && makesFunctions(fn)) && known.flow.contexts.within(context, () => hasProperThis(fn, receivesObject))
  );
}

const readsThis = ({ body }: SealedFunction): boolean => bodyReferencesOwnThis(body);

/** Whether its code binds `this` as it is given: it reads none, or gets an object in every call. */
const hasProperThis = (fn: SealedFunction, receivesObject: (fn: ts.Node) => boolean): boolean =>
  !readsThis(fn) || receivesObject(fn);

/** Whether the code holds a function or class, which each of several bodies with this text would have to make. */
const makesFunctions = ({ body }: SealedFunction): boolean =>
  nodesOf(body, (node) => api.isFunctionLike(node) || api.isClassLike(node)).length > 0;

const isArguments = (node: ts.Node): boolean => api.isIdentifier(node) && node.text === "arguments";

/**
 * Whether the function's body can be one of its own: it takes its parameters as they come, closes over nothing but the
 * top level's names, and does not look at how it was called.
 */
function isTypable(fn: ts.Node, known: KnownTypes): fn is SealedFunction {
  return (
    hasNoOwnScope(fn) &&
    !fn.asteriskToken &&
    !fn.modifiers?.length &&
    fn.parameters.every(
      ({ name, initializer, dotDotDotToken }) =>
        (api.isIdentifier(name) || onlyNamesParts(name)) && !initializer && !dotDotDotToken,
    ) &&
    ownNodesOf(fn.body, looksAtItsCall).length === 0 &&
    nodesOf(fn.body, (node) => api.isIdentifier(node) && isFromAround(node, fn, known)).length === 0
  );
}

/** Whether the pattern does nothing but give names to properties. */
const onlyNamesParts = (pattern: ts.BindingPattern): boolean =>
  api.isObjectBindingPattern(pattern) &&
  pattern.elements.every(
    (part) =>
      partKey(part) !== undefined && !part.initializer && (api.isIdentifier(part.name) || onlyNamesParts(part.name)),
  );

/** Whether no name belongs to the function alone, as that of a function expression, and no call around makes it. */
function hasNoOwnScope(fn: ts.Node): fn is SealedFunction {
  if (api.isFunctionExpression(fn)) return !fn.name;
  if (api.isFunctionDeclaration(fn)) return !!fn.body && api.isSourceFile(fn.parent);
  return (api.isMethodDeclaration(fn) || api.isConstructorDeclaration(fn)) && !!fn.body && isPlainClass(fn.parent);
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
