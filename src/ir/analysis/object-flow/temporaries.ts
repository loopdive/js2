// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9205) The instances that nothing keeps: once the function that ran `new` has ended, no code can reach them. Each
// expression that can have such an instance as its value uses it in one of the ways below; any other one keeps it.
import type ts from "typescript";
import { isNonReferenceName, skipOuterExpressions } from "../../../shared/binding-writes.js";
import { findConstructorImplementation } from "../../../shared/class-syntax.js";
import { outermostTransparent } from "../../../shared/transparent-expressions.js";
import { ts as api } from "../../../ts-api.js";
import { suspends } from "../loop-counter.js";
import type { KnownTypes } from "./known-types.js";
import { join, type Known, objectsOf } from "./known.js";
import type { AbstractObject } from "./objects.js";
import { type Binding, isBinding, isFunction } from "./source-index.js";
import { isObjectPrototype, isPlainBelow } from "./sealed-layouts.js";
import { codeAround } from "./start-up.js";

const { SyntaxKind } = api;

/** Operators that only test an operand, or that have it as their value, which is looked at in its turn. */
const HARMLESS_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
  SyntaxKind.CommaToken,
]);
/** They store the right operand as it is, which is their value too. */
const STORING_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.EqualsToken,
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);

/** What only looks at the value or drops it, or, as `? :`, has it as its own value. */
const HARMLESS_USES: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.ConditionalExpression,
  SyntaxKind.TypeOfExpression,
  SyntaxKind.VoidExpression,
  SyntaxKind.ExpressionStatement,
  SyntaxKind.IfStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
  SyntaxKind.ForStatement,
]);

/** What its properties can run is known: every prototype is, and code outside the program changes none of them. */
const isKnownThroughout = (instance: AbstractObject): boolean =>
  !instance.isHandedOut &&
  isPlainBelow(instance) &&
  [...instance.chain()].every((each) => !each.prototypes.open && (!each.isHandedOut || isObjectPrototype(each)));

/** Which of the `instances`, each made by a constructor of the program, are temporary. */
export function temporaries(known: KnownTypes, instances: Iterable<AbstractObject>): ReadonlySet<AbstractObject> {
  const { flow } = known;
  const found = new Set([...instances].filter(isKnownThroughout));
  const keep = (values: Known): void => {
    for (const object of objectsOf(values)) found.delete(object);
  };
  keep(flow.thrown);
  for (const object of flow.objects()) {
    // The analysis has one for every function, but only code that spells `arguments` gets it.
    const isUnused = flow.madeWith(object, "arguments") === object && !mentionsArguments(object.origin.at as ts.Node);
    if (!isUnused) for (const values of [object.held(), object.iterated, object.prototypes]) keep(values);
  }
  const uses = new Uses(known);
  const visit = (node: ts.Node): void => {
    if (found.size === 0) return;
    // `super.x` uses `this` without an expression for it.
    if (node.kind === SyntaxKind.SuperKeyword && !api.isCallExpression(node.parent)) keep(selfAt(node, known));
    if (api.isExpression(node) && skipOuterExpressions(node) === node)
      for (const object of objectsOf(known.expression(node)))
        if (found.has(object) && !uses.isPassing(node, object)) found.delete(object);
    api.forEachChild(node, visit);
  };
  for (const source of known.sources) visit(source);
  return found;
}

/** What `this` is at `node`, over all calls. The fields of a class get theirs from the class. */
function selfAt(node: ts.Node, { flow }: KnownTypes): Known {
  let code = codeAround(node)!;
  while (api.isArrowFunction(code)) code = codeAround(code)!;
  const owner = api.isFunctionLike(code) ? code : code.parent;
  return join(...flow.contexts.each(owner, () => flow.functions.activation(owner).self));
}

class Uses {
  readonly #confined = new Map<Binding, boolean>();

  constructor(private readonly known: KnownTypes) {}

  /** Whether what the code around `node` does with its value, `instance`, is over when the function around it ends. */
  isPassing(node: ts.Expression, instance: AbstractObject): boolean {
    const own = codeAround(node);
    if (!own || !isFunction(own) || suspends(own)) return false;
    // The `this` of an arrow function stays with it.
    if (node.kind === SyntaxKind.ThisKeyword && api.isArrowFunction(own)) return false;
    const use = outermostTransparent(node);
    const { parent } = use;
    if (api.isPropertyAccessExpression(parent)) return this.#isPlainAccess(parent, instance);
    if (api.isCallExpression(parent) || api.isNewExpression(parent)) return this.#isPlainArgument(use, parent);
    if (api.isVariableDeclaration(parent)) return this.#isConfined(parent);
    if (api.isBinaryExpression(parent)) return this.#isPlainOperand(use, parent);
    if (api.isPrefixUnaryExpression(parent)) return parent.operator === SyntaxKind.ExclamationToken;
    return HARMLESS_USES.has(parent.kind);
  }

  #isPlainOperand(use: ts.Node, { left, operatorToken: { kind } }: ts.BinaryExpression): boolean {
    if (HARMLESS_OPERATORS.has(kind)) return true;
    if (!STORING_OPERATORS.has(kind)) return false;
    if (use === left) return true;
    const target = skipOuterExpressions(left);
    const declaration = api.isIdentifier(target) ? this.known.declarationOf(target) : undefined;
    return declaration !== undefined && isBinding(declaration) && this.#isConfined(declaration);
  }

  /** A field of its own, or a method that a call at this place runs on it. */
  #isPlainAccess(access: ts.PropertyAccessExpression, instance: AbstractObject): boolean {
    const name = access.name.text;
    if (instance.runsCode(name)) return false;
    const use = outermostTransparent(access);
    const { parent } = use;
    if (api.isDeleteExpression(parent) || api.isTaggedTemplateExpression(parent)) return false;
    if (api.isCallExpression(parent) && parent.expression === use)
      return this.#runsOnly(access, (code) => !code || !suspends(code));
    return instance.names()?.includes(name) === true;
  }

  #isPlainArgument(use: ts.Node, call: ts.CallExpression | ts.NewExpression): boolean {
    const given = call.arguments ?? [];
    const index = given.findIndex((argument) => argument === use);
    if (index < 0 || given.some(api.isSpreadElement)) return false;
    return this.#runsOnly(call.expression, (code) => code !== undefined && this.#isTaken(code, index));
  }

  /** Whether `callee` is always a function or a class of the program with such code: undefined for a class without any. */
  #runsOnly(callee: ts.Expression, isSuch: (code: ts.FunctionLikeDeclaration | undefined) => boolean): boolean {
    const { flow } = this.known;
    const { types, open } = this.known.expression(callee);
    const functions = objectsOf({ types });
    const isKnown = !open && functions.length > 0 && !types.has("Function");
    return (
      isKnown &&
      functions.every((fn) => {
        const { at } = fn.origin;
        if (typeof at === "string" || flow.madeWith(fn, "function") !== fn) return false;
        return api.isClassLike(at) ? isSuch(findConstructorImplementation(at)) : isFunction(at) && isSuch(at);
      })
    );
  }

  /** The function gets argument `index` as a local of its own and in no other way. */
  #isTaken(fn: ts.FunctionLikeDeclaration, index: number): boolean {
    const last = fn.parameters.at(-1);
    const parameter = fn.parameters[index] ?? (last?.dotDotDotToken && last);
    if (!parameter) return true;
    return !parameter.dotDotDotToken && !parameter.modifiers?.length && this.#isConfined(parameter);
  }

  /**
   * The binding is a name in a function that runs in one go, and no code inside that runs at another time has it. In
   * sloppy code `arguments` has what a parameter holds.
   */
  #isConfined(declaration: Binding): boolean {
    const known = this.#confined.get(declaration);
    if (known !== undefined) return known;
    const own = codeAround(declaration);
    const { name } = declaration;
    const isElsewhere = (each: ts.Identifier): boolean =>
      each.text === (name as ts.Identifier).text && codeAround(each) !== own;
    const isConfined =
      own !== undefined &&
      isFunction(own) &&
      !suspends(own) &&
      api.isIdentifier(name) &&
      !mentionsArguments(own) &&
      !mentions(own, isElsewhere);
    this.#confined.set(declaration, isConfined);
    return isConfined;
  }
}

const mentionsArguments = (code: ts.Node): boolean => mentions(code, ({ text }) => text === "arguments");

/** Whether a name that is read or stored anywhere in the code is such a one. */
function mentions(code: ts.Node, isSuch: (name: ts.Identifier) => boolean): boolean {
  const visit = (node: ts.Node): boolean =>
    (api.isIdentifier(node) && !isNonReferenceName(node) && isSuch(node)) || api.forEachChild(node, visit) === true;
  return visit(code);
}
