// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869, #8944) Which fields a constructor always gives its object before anything can read them.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { isStoreTarget } from "../../../shared/binding-writes.js";
import { definedName, isEnumerable, type OwnDefinition } from "./own-definitions.js";

/** What runs on a new object, in order: that of a parent with `super(…)`, or first where there is no body. */
export interface Start {
  readonly fields?: readonly ts.PropertyDeclaration[];
  /** The texts of the private methods and accessors, which the object gets just before the fields. */
  readonly privateMethods?: readonly string[];
  readonly parameters?: readonly ts.ParameterDeclaration[];
  readonly body?: ts.ConciseBody;
  /** What a class with a parent can inherit from, or undefined where the file does not show all of it. */
  readonly parents?: () => readonly Start[] | undefined;
}

/** What the walk asks about the new object. */
export interface NewObject {
  /** The functions that `callee` can be, or undefined where code can run that the file does not show. */
  functions(callee: ts.Expression): readonly ts.FunctionLikeDeclaration[] | undefined;
  /** `callee` is `call` or `apply` of the language. */
  isCallOrApply(callee: ts.Expression): boolean;
  /** What the call defines on the object with values alone, as {@link ownDefinitions} says. */
  definitions(call: ts.CallExpression): readonly OwnDefinition[] | undefined;
  /** Reading or storing the field calls a function. */
  hasAccessor(name: string): boolean;
}

/** Fields that are stored: all of them where no code arrives. */
export type Fields = ReadonlySet<string> | "all";

/** (#9664) What a constructor stores first, in the order in which every run of it does. */
export interface StartOrder {
  readonly order: readonly string[];
  /** Those of them that are not enumerable. */
  readonly hidden: ReadonlySet<string>;
}

/** The fields that are stored whichever of two ways the code went. */
export const bothFields = (a: Fields, b: Fields): Fields =>
  a === "all" ? b : b === "all" ? a : new Set([...a].filter((name) => b.has(name)));

/** Stands among the fields for a private method, whose text is the key of what the prototype holds in the analysis. */
export const privateMethodMark = (text: string): string => `${text}()`;

interface Called {
  readonly callee: ts.Expression;
  readonly args: readonly ts.Expression[];
}

class Walk {
  #stored: Fields = new Set();
  /** Fields that code reads before it has stored them. */
  readonly #early = new Set<string>();
  readonly #hidden = new Set<string>();
  /** Two ways through the code store different fields or the same ones in another order, or a store is not followed. */
  #isAnyOrder = false;
  /** Something can see the object from here on, so later stores come too late. */
  #isSeen = false;
  /** A function that is walked may have returned already. */
  #mayBeOver = false;
  readonly #running = new Set<object>();
  /** The classes whose constructors run, the innermost last: what their `super(…)` means. */
  readonly #waiting: Start[] = [];

  constructor(private readonly object: NewObject) {}

  get stored(): Fields {
    return this.#stored === "all" ? "all" : new Set([...this.#stored].filter((name) => !this.#early.has(name)));
  }

  /** Undefined where the order can differ. */
  get order(): StartOrder | undefined {
    return this.#isAnyOrder || this.#stored === "all" ? undefined : { order: [...this.#stored], hidden: this.#hidden };
  }

  start(start: Start): void {
    const { parameters = [], body } = start;
    const isDerived = start.parents !== undefined && body !== undefined;
    if (isDerived) this.#waiting.push(start);
    else this.#create(start);
    parameters.forEach(this.#read);
    // `constructor(private x: number)`
    for (const { name, modifiers } of isDerived ? [] : parameters)
      if (modifiers && api.isIdentifier(name)) this.#store(name.text);
    if (body) this.#read(body);
    if (isDerived) this.#waiting.pop();
  }

  /** Runs the parent, and then the fields of the class. */
  #create({ fields = [], privateMethods = [], parents }: Start): void {
    if (parents) this.#oneOf(parents(), (parent) => this.start(parent));
    for (const text of privateMethods) this.#store(privateMethodMark(text));
    for (const { name, initializer } of fields) {
      this.#read(name);
      if (initializer) this.#read(initializer);
      if (api.isIdentifier(name) || api.isStringLiteral(name) || api.isPrivateIdentifier(name)) this.#store(name.text);
    }
  }

  /** Runs one of `callees`, whose `return` does not end the code around it. */
  #oneOf<T extends object>(callees: readonly T[] | undefined, run: (callee: T) => void): void {
    if (!callees || callees.some((callee) => this.#running.has(callee))) {
      this.#isSeen = true;
      return;
    }
    const mayBeOver = this.#mayBeOver;
    const runs = callees.map((callee) => () => {
      this.#running.add(callee);
      run(callee);
      this.#running.delete(callee);
      this.#mayBeOver = mayBeOver;
    });
    this.#ways(runs);
  }

  #store(name: string): void {
    if (this.object.hasAccessor(name)) this.#isSeen = true;
    if (this.#isSeen || this.#stored === "all") return;
    if (this.#mayBeOver) {
      this.#isAnyOrder ||= !this.#stored.has(name);
      return;
    }
    this.#stored = new Set([...this.#stored, name]);
  }

  readonly #read = (node: ts.Node): void => {
    if (this.#isSeen) return;
    if (api.isBinaryExpression(node) && node.operatorToken.kind === api.SyntaxKind.EqualsToken) this.#assign(node);
    else if (isFieldOfThis(node)) {
      if (api.isPrivateIdentifier(node.name)) this.#load(privateMethodMark(node.name.text));
      // `this.n++` or `[this.n] = …`
      if (isStoreTarget(node) && this.#stored !== "all") this.#isAnyOrder ||= !this.#stored.has(node.name.text);
      this.#load(node.name.text);
    } else if (showsThis(node)) this.#isSeen = true;
    else if (api.isCallExpression(node))
      this.#ways(api.isOptionalChain(node) ? [() => this.#call(node), () => {}] : [() => this.#call(node)]);
    else if (api.isIfStatement(node)) this.#branch(node.expression, node.thenStatement, node.elseStatement);
    else if (api.isConditionalExpression(node)) this.#branch(node.condition, node.whenTrue, node.whenFalse);
    else if (api.isReturnStatement(node)) {
      if (node.expression) this.#read(node.expression);
      this.#mayBeOver = true;
    } else if (runsAlways(node)) api.forEachChild(node, this.#read);
    else if (!api.isFunctionLike(node) || api.isArrowFunction(node))
      api.forEachChild(node, (child) => this.#ways([() => this.#read(child), () => {}]));
  };

  #load(name: string): void {
    if (this.#stored !== "all" && !this.#stored.has(name)) this.#early.add(name);
    if (this.object.hasAccessor(name)) this.#isSeen = true;
  }

  #assign({ left, right }: ts.BinaryExpression): void {
    if (!isFieldOfThis(left)) this.#read(left);
    this.#read(right);
    if (!isFieldOfThis(left)) return;
    // A private field that is not there yet is not made by a store, which throws.
    if (api.isPrivateIdentifier(left.name)) this.#load(left.name.text);
    this.#store(left.name.text);
  }

  #branch(condition: ts.Node, ...ways: readonly (ts.Node | undefined)[]): void {
    this.#read(condition);
    this.#ways(ways.map((way) => () => way && this.#read(way)));
  }

  /** One of them runs. */
  #ways(ways: readonly (() => void)[]): void {
    const before = this.#stored;
    let after: Fields = "all";
    const orders = new Set<string>();
    for (const way of ways) {
      this.#stored = before;
      way();
      after = bothFields(after, this.#stored);
      if (this.#stored !== "all") orders.add([...this.#stored].join());
    }
    this.#isAnyOrder ||= orders.size > 1;
    this.#stored = after;
  }

  #call(node: ts.CallExpression): void {
    const created = node.expression.kind === api.SyntaxKind.SuperKeyword ? this.#waiting.at(-1) : undefined;
    if (created) {
      node.arguments.forEach(this.#read);
      this.#create(created);
      return;
    }
    const definitions = this.object.definitions(node);
    if (definitions) {
      definitions.forEach(({ initializer }) => this.#read(initializer));
      for (const each of definitions) {
        this.#store(definedName(each));
        if (!isEnumerable(each)) this.#hidden.add(definedName(each));
      }
      return;
    }
    const { callee, args } = this.#calledOnThis(node) ?? {};
    if (!callee) {
      api.forEachChild(node, this.#read);
      return;
    }
    this.#read(callee);
    args!.forEach(this.#read);
    this.#oneOf(this.object.functions(callee), ({ parameters, body }) => this.start({ parameters, body }));
  }

  /** `this.f(…)`, `f.call(this, …)` or `f.apply(this, …)`. */
  #calledOnThis({ expression, arguments: args }: ts.CallExpression): Called | undefined {
    if (!api.isPropertyAccessExpression(expression)) return undefined;
    if (isThis(expression.expression)) return { callee: expression, args };
    const [self, ...others] = args;
    return isThis(self) && this.object.isCallOrApply(expression)
      ? { callee: expression.expression, args: others }
      : undefined;
  }
}

/** The fields that are stored before anything else can see the new object, and before the constructor can leave. */
export const fieldsFromTheStart = (start: Start, object: NewObject): Fields => walked(start, object).stored;

/** Printing asks for it once the analysis is at its end, when the functions that a constructor calls are known. */
export const orderFromTheStart = (start: Start, object: NewObject): StartOrder | undefined =>
  walked(start, object).order;

function walked(start: Start, object: NewObject): Walk {
  const walk = new Walk(object);
  walk.start(start);
  return walk;
}

const isThis = (node: ts.Node | undefined): boolean => node?.kind === api.SyntaxKind.ThisKeyword;

export const isFieldOfThis = (node: ts.Node): node is ts.PropertyAccessExpression =>
  api.isPropertyAccessExpression(node) && isThis(node.expression);

/** The object leaves the walked code, or `eval` can reach it. */
const showsThis = (node: ts.Node): boolean =>
  isThis(node) || node.kind === api.SyntaxKind.SuperKeyword || (api.isIdentifier(node) && node.text === "eval");

const SHORT_CIRCUIT: ReadonlySet<ts.SyntaxKind> = new Set([
  api.SyntaxKind.AmpersandAmpersandToken,
  api.SyntaxKind.BarBarToken,
  api.SyntaxKind.QuestionQuestionToken,
  api.SyntaxKind.AmpersandAmpersandEqualsToken,
  api.SyntaxKind.BarBarEqualsToken,
  api.SyntaxKind.QuestionQuestionEqualsToken,
]);

/** All its parts run, in order, where it is reached and nothing throws. */
const runsAlways = (node: ts.Node): boolean =>
  api.isBlock(node) ||
  api.isExpressionStatement(node) ||
  api.isVariableStatement(node) ||
  api.isVariableDeclarationList(node) ||
  api.isVariableDeclaration(node) ||
  api.isParenthesizedExpression(node) ||
  api.isNewExpression(node) ||
  api.isArrayLiteralExpression(node) ||
  api.isObjectLiteralExpression(node) ||
  api.isPropertyAssignment(node) ||
  api.isPrefixUnaryExpression(node) ||
  (api.isBinaryExpression(node) && !SHORT_CIRCUIT.has(node.operatorToken.kind));
