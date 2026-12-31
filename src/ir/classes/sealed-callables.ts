// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9045) The functions of a program with sealed constructors that can have a body of their own for direct calls, with
 * what reaches them over all of their calls. (#9117) A function object that a helper makes for each of its calls has a
 * body for each: one text is then several functions, told apart by the call.
 */
import { identifierWritesOf, isNonReferenceName } from "../../shared/binding-writes.js";
import type { ts } from "../../ts-api.js";
import { bodyReferencesOwnThis } from "../../shared/body-references-own-this.js";
import {
  classFields,
  classHeritage,
  findConstructorImplementation,
  isClassConstructor,
  isDerivedConstructor,
  isTopLevelClass,
} from "../../shared/class-syntax.js";
import { refersToPrivateName } from "../../shared/private-names.js";
import { ts as api } from "../../ts-api.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { isInside } from "../analysis/loop-shape.js";
import type { Context } from "../analysis/object-flow/contexts.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { join, type Known, objectsOf, only } from "../analysis/object-flow/known.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { FieldType, SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import { hasModifier } from "../analysis/object-flow/source-index.js";
import { onlyNamesParts, passedAs, spelledName } from "../analysis/object-flow/pattern-parts.js";
import { isSuperCall } from "../objects/super-syntax.js";
import { useOfClass } from "./local-classes.js";
import { isScopeOfOneRun } from "./names-of-one-run.js";
import type { SealedCall } from "./sealed-invocations.js";
import type { PrivateNames } from "./sealed-private-names.js";

/** (#9150) A constructor, method or (#9512) accessor of a class too: `codeOf` a class is its constructor. */
export type SealedFunction = (ts.FunctionExpression | ts.FunctionDeclaration | ClassCode) & { readonly body: ts.Block };
export type ClassCode = ts.MethodDeclaration | ts.ConstructorDeclaration | ts.AccessorDeclaration;

/** (#9530) Or a class, for the code of its instance fields. */
export type SealedSource = SealedFunction | ts.ClassDeclaration;

/** The code that a call or `new` of the function or class runs: a class without a constructor only has its fields. */
export const codeOf = (maker: ts.Node): ts.Node =>
  (api.isClassLike(maker) ? findConstructorImplementation(maker) : undefined) ?? maker;

/** What the facts about the program say of some code. */
export interface CodeFacts {
  /** Whether every call of the function has an object as `this`; so has one that nothing calls. */
  receivesObject(fn: ts.Node): boolean;
  /** `SourceJoin.replacesBody`. */
  replacesBody(fn: ts.Node): boolean;
  isStruct(object: AbstractObject): boolean;
  readonly privateNames: Pick<PrivateNames, "isFixed" | "isFixedIn">;
}

/** What a function gets and gives, over all its calls. */
export interface SealedCallable {
  readonly fn: SealedSource;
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
  /**
   * (#9530) What runs first, on the same object and with the same arguments: the fields of the class before the code of
   * its constructor, and the parent's constructor before the fields of a class that has none.
   */
  readonly before?: SealedCallable;
}

export interface Callables {
  /** The function, or the constructor of the class. */
  of(made: AbstractObject): SealedCallable | undefined;
  /**
   * (#9698) The same for a call that can go through the function object instead. That is faster where the code reads the
   * fields of general objects through `this`: the backends remember where they are, but not in a body for direct calls.
   */
  forCall(made: AbstractObject): SealedCallable | undefined;
  /** What `super(…)` runs in the constructor of the class: "none" where no parent has code. */
  ofParent(made: AbstractObject): SealedCallable | "none" | undefined;
  /** (#9530) The code of the class's instance fields, which `super(…)` runs once the parent is done. */
  fieldsOf(node: ts.ClassLikeDeclaration): SealedCallable | undefined;
}

/** `callAt`: the direct call that `call` is in the current context. */
export function sealedCallables(
  known: KnownTypes,
  { typeOfValue }: Pick<SealedLayouts, "typeOfValue">,
  code: CodeFacts,
  callAt: (call: ts.CallExpression) => SealedCall | undefined,
): Callables {
  const { contexts, functions } = known.flow;
  const found = new Map<AbstractObject, SealedCallable | undefined>();
  const fields = new Map<ts.Node, SealedCallable | undefined>();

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

  const selfOf = (fn: SealedFunction | ts.ClassLikeDeclaration): FieldType =>
    typeOfValue(join(...contexts.each(fn, () => functions.activation(fn).self)));

  const describe = (fn: SealedFunction, context: Context | undefined): SealedCallable | undefined => {
    const passed = handedOn(fn);
    if (!passed) return undefined;
    const isApart = isAlwaysApart(fn, context) || passed.length > fn.parameters.length;
    if (!canRunDirectly(fn, isApart, code)) return undefined;
    const result = known.declared(fn);
    const named = fn.parameters.map((parameter) =>
      parameter.initializer || !api.isIdentifier(parameter.name)
        ? passedAs(parameter, known)
        : known.declared(parameter),
    );
    return {
      fn,
      context,
      isApart,
      self: readsThis(fn) ? selfOf(fn) : undefined,
      parameters: [...named, ...passed.slice(named.length)].map(typeOfValue),
      result: isNothing(result) ? undefined : typeOfValue(result),
    };
  };

  const describeFields = (fn: ts.ClassLikeDeclaration): SealedCallable | undefined => {
    if (!isTypableClass(fn, known, code)) return undefined;
    return { fn, context: undefined, isApart: true, self: selfOf(fn), parameters: [], result: undefined };
  };
  const fieldsOf = (node: ts.ClassLikeDeclaration): SealedCallable | undefined => {
    if (!fields.has(node)) fields.set(node, describeFields(node));
    return fields.get(node);
  };
  const constructorOf = (made: AbstractObject, node: ts.ClassLikeDeclaration): SealedCallable | undefined => {
    const own = fieldsOf(node);
    if (!classHeritage(node)) return own;
    const before = ofParent(made);
    if (!own || !before) return undefined;
    return before === "none" ? own : { ...own, parameters: before.parameters, before };
  };
  const ofParent = (made: AbstractObject): SealedCallable | "none" | undefined => {
    const parent = parentOf(made);
    if (!parent || !hasNoCode(parent)) return parent && of(parent);
    return classHeritage(parent.origin.at as ts.ClassLikeDeclaration) ? ofParent(parent) : "none";
  };

  /** Whether a leading `super(…)` can be a direct call. Of a function or a built-in class it cannot, nor of their heirs. */
  const hasCallableParent = (made: AbstractObject, fn: SealedFunction): boolean =>
    !leadingSuper(fn) || ofParent(made) !== undefined;

  const of = (made: AbstractObject): SealedCallable | undefined => {
    if (found.has(made)) return found.get(made);
    found.set(made, undefined); // for a function that hands its arguments on to itself
    const { at, context } = made.origin;
    const fn = codeOf(at as ts.Node);
    if (api.isClassLike(fn)) found.set(made, constructorOf(made, fn));
    else if (isTypable(fn, known, code) && hasCallableParent(made, fn)) {
      const callable = contexts.within(context, () => describe(fn, context));
      const before = startsWithFields(fn) ? fieldsOf(fn.parent as ts.ClassDeclaration) : undefined;
      found.set(made, callable && { ...callable, before });
    }
    return found.get(made);
  };
  const isGeneral = ({ fn }: SealedCallable): boolean =>
    contexts.each(fn, () => objectsOf(functions.activation(fn).self)).some((selves) => !selves.every(code.isStruct));
  const forCall = (made: AbstractObject): SealedCallable | undefined => {
    const callable = of(made);
    return callable?.self && !onlyFillsThis(callable.fn) && isGeneral(callable) ? undefined : callable;
  };
  return { of, forCall, ofParent, fieldsOf };
}

/** Whether the class has neither a constructor nor fields, so that only its parents run code for a new instance. */
export function hasNoCode({ origin: { at } }: AbstractObject): boolean {
  const code = codeOf(at as ts.Node);
  return api.isClassLike(code) && classFields(code, "instance").length === 0;
}

/** The class of the file that another one has as its parent for good. */
export function parentOf(maker: AbstractObject | undefined): AbstractObject | undefined {
  const { types, open } = maker?.prototypes ?? {};
  const [parent, ...others] = types ?? [];
  const isClass = !open && others.length === 0 && typeof parent === "object" && parent.code?.isClass === true;
  return isClass ? parent : undefined;
}

/**
 * Whether the function, or the constructor and the fields of the class, have bodies for direct calls whatever other
 * functions have: they do not use their `arguments`.
 */
export function hasPlainBody(made: AbstractObject, known: KnownTypes, code: CodeFacts): boolean {
  const { at, context } = made.origin;
  const node = at as ts.Node;
  const hasFields = api.isClassLike(node) && classFields(node, "instance").length > 0;
  if (hasFields && !isTypableClass(node, known, code)) return false;
  const fn = codeOf(node);
  if (api.isClassLike(fn)) return hasFields;
  if (!isTypable(fn, known, code) || ownNodesOf(fn.body, isArguments).length > 0) return false;
  const canRun = (): boolean => canRunDirectly(fn, isAlwaysApart(fn, context), code);
  return known.flow.contexts.within(context, canRun);
}

/** Whether a function that ends with `result` gives no value: undefined, or it always throws. */
export const isNothing = ({ types, open }: Known): boolean => !open && [...types].every((type) => type === "undefined");

const canRunDirectly = (fn: SealedFunction, isApart: boolean, code: CodeFacts): boolean =>
  (!readsThis(fn) || code.receivesObject(fn)) && !(isApart && holds(fn.body, hasOneUnit));

/** Whether the body for direct calls is never the function object's. */
const isAlwaysApart = (fn: SealedFunction, context: Context | undefined): boolean =>
  context !== undefined || !hasNoOwnScope(fn);

const readsThis = (fn: SealedFunction): boolean =>
  bodyReferencesOwnThis(fn.body) || leadingSuper(fn) !== undefined || startsWithFields(fn);

/** (#9698) Whether the code uses `this` for nothing but stores in its named properties. */
const onlyFillsThis = (fn: SealedSource): boolean =>
  ownNodesOf(fn, ({ kind }) => kind === api.SyntaxKind.ThisKeyword).every(({ parent }) => {
    const { parent: store } = parent;
    return (
      api.isPropertyAccessExpression(parent) &&
      api.isBinaryExpression(store) &&
      store.left === parent &&
      store.operatorToken.kind === api.SyntaxKind.EqualsToken
    );
  });

/** (#9530) Whether the code of the class's fields runs before that of its constructor. */
const startsWithFields = (fn: SealedFunction): boolean =>
  isClassConstructor(fn) && !classHeritage(fn.parent) && classFields(fn.parent, "instance").length > 0;

/** Whether several bodies with the function in their text can each make its own: it is neither async nor a generator. */
const canHaveCopies = (node: ts.Node): boolean =>
  (api.isFunctionDeclaration(node) || api.isFunctionExpression(node) || api.isArrowFunction(node)) &&
  !node.asteriskToken &&
  !node.modifiers?.length;

/** (#9664) Whether only one body can hold the function or class. */
const hasOneUnit = (node: ts.Node): boolean => isFunctionOrClass(node) && !canHaveCopies(node);

const holds = (code: ts.Node, isOne: (node: ts.Node) => boolean): boolean => nodesOf(code, isOne).length > 0;

const isFunctionOrClass = (node: ts.Node): boolean => api.isFunctionLike(node) || api.isClassLike(node);

const refersTo = (node: ts.Node, name: string): boolean =>
  api.isIdentifier(node) && node.text === name && !isNonReferenceName(node);

const isArguments = (node: ts.Node): boolean => refersTo(node, "arguments");

/**
 * Whether the function's body can be one of its own: it takes its parameters as they come, closes over nothing but the
 * top level's names, and does not look at how it was called.
 */
function isTypable(fn: ts.Node, known: KnownTypes, { privateNames, replacesBody }: CodeFacts): fn is SealedFunction {
  return (
    (hasNoOwnScope(fn) || (isClassCode(fn, known) && hasFixedNames(fn, privateNames))) &&
    !fn.asteriskToken &&
    !hasModifier(fn, api.ModifierFlags.Async | api.ModifierFlags.Static) &&
    !replacesBody(fn) &&
    fn.parameters.every(
      (parameter) =>
        (api.isIdentifier(parameter.name) || (onlyNamesParts(parameter.name) && !parameter.initializer)) &&
        !parameter.dotDotDotToken &&
        !parameter.modifiers?.length &&
        hasPlainDefault(parameter, fn, known),
    ) &&
    ownNodesOf(fn.body, looksAtItsCall).length === 0 &&
    [...fn.parameters, fn.body].every((code) => closesOverNothing(code, fn, known))
  );
}

/** (#9530) The same of the code of the class's instance fields, whose names nothing computes. */
function isTypableClass(
  node: ts.ClassLikeDeclaration,
  known: KnownTypes,
  { privateNames }: CodeFacts,
): node is ts.ClassDeclaration {
  const isPlainField = ({ name, initializer, modifiers }: ts.PropertyDeclaration): boolean =>
    fieldKey(name) !== undefined &&
    !modifiers?.length &&
    (!initializer ||
      (hasFixedNames(initializer, privateNames) &&
        !holds(initializer, isFunctionOrClass) &&
        nodesOf(initializer, isSuper).length === 0 &&
        ownNodesOf(initializer, looksAtItsCall).length === 0 &&
        closesOverNothing(initializer, node, known)));
  const own = classFields(node, "instance");
  return isTopLevelClass(node) && own.length > 0 && own.every(isPlainField);
}

/** The key of the slot for a field of a class; none for one that is computed or {@link spelledName} excludes. */
export function fieldKey(name: ts.PropertyName): string | undefined {
  return api.isPrivateIdentifier(name) ? name.text : spelledName(name);
}

const closesOverNothing = (code: ts.Node, fn: ts.Node, known: KnownTypes): boolean =>
  nodesOf(code, (node) => api.isIdentifier(node) && isFromAround(node, fn, known)).length === 0;

const hasFixedNames = (code: ts.Node, { isFixed }: CodeFacts["privateNames"]): boolean =>
  !refersToPrivateName(code, (name) => !isFixed(name));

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

/** Whether the code uses no name that belongs to the function alone, as that of a function expression, and no call around makes it. */
const hasNoOwnScope = (fn: ts.Node): fn is SealedFunction => {
  if (!api.isFunctionExpression(fn)) return api.isFunctionDeclaration(fn) && !!fn.body && isScopeOfOneRun(fn.parent);
  const { name, parameters, body } = fn;
  return (
    !name || [...parameters, body].every((code) => nodesOf(code, (node) => refersTo(node, name.text)).length === 0)
  );
};

function isClassCode(fn: ts.Node, known: KnownTypes): fn is ClassCode & { readonly body: ts.Block } {
  if (!(api.isMethodDeclaration(fn) || isClassConstructor(fn) || api.isAccessor(fn)) || !fn.body) return false;
  if (!isTopLevelClass(fn.parent) && !(api.isClassExpression(fn.parent) && useOfClass(fn.parent, known) === "direct"))
    return false;
  // Without a leading `super(…)`, a derived constructor may throw at its end, or give an object of its own.
  const leading = leadingSuper(fn);
  return (
    isDerivedConstructor(fn) === (leading !== undefined) &&
    nodesOf(fn.body, isSuper).every(({ parent }) => parent === leading)
  );
}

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

/** The nodes of the code itself and of the arrow functions in it, which share its `this` and its `arguments`. */
const ownNodesOf = (code: ts.Node, isSuch: (node: ts.Node) => boolean): readonly ts.Node[] =>
  nodesOf(code, isSuch, (node) => api.isFunctionLike(node) && !api.isArrowFunction(node));
