// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Finds the uses of a value and follows it through variables, calls, results and properties.
import type ts from "typescript";
import type { KnownTypes } from "../object-flow/known-types.js";
import { isNumber, objectsOf } from "../object-flow/known.js";
import { type FunctionNode, isBinding, isFunction } from "../object-flow/source-index.js";
import { isImportBinding, isResolvedBinding, type ModuleExports } from "../../modules/module-export-resolution.js";
import { identifierValueSymbol } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import {
  ADDITION,
  ARITHMETIC,
  ARRAY_METHODS,
  BITWISE,
  OF_TYPED_ARRAY,
  DATE_METHOD,
  EITHER,
  EQUALITY,
  GIVES_ELEMENT,
  GIVES_LIST,
  NUMBER_METHODS,
  ORDER,
  SEQUENCE_METHODS,
  STRING_METHODS,
  WITH_ELEMENT,
  isAnswer,
  isWrapper,
  noteBuiltIn,
} from "./use-evidence.js";
import { isTypedArray } from "./guessed-kinds.js";
import { elementsOf, type Kind, type LikelyKind, noUses, propertyOf, resultOf, type ValueUses } from "./value-uses.js";

export interface UsedProgram {
  readonly known: KnownTypes;
  readonly exports: ModuleExports;
  readonly checker: ts.TypeChecker;
}

const { SyntaxKind } = api;

export class UseGraph {
  readonly #reads = new Map<ts.Declaration, ts.Identifier[]>();
  /** The reads of a property, by its name: objects are not told apart. */
  readonly #accesses = new Map<string, ts.Node[]>();
  /** The functions that a property holds, by its name. */
  readonly #methods = new Map<string, FunctionNode[]>();
  readonly #ofBinding = new Map<ts.Declaration, ValueUses>();
  readonly #ofProperty = new Map<string, ValueUses>();
  /** What the callers do with a result. */
  readonly #ofResult = new Map<ts.Node, ValueUses>();
  /** What waits for its uses: following them right away would go as deep as the program is large. */
  readonly #waiting: (() => void)[] = [];

  constructor(private readonly program: UsedProgram) {
    for (const source of program.known.sources) this.#index(source);
  }

  get methods(): ReadonlyMap<string, readonly FunctionNode[]> {
    return this.#methods;
  }

  ofBinding(declaration: ts.Declaration): ValueUses {
    return this.#settled(this.#binding(declaration));
  }

  ofReads(reads: readonly ts.Expression[]): ValueUses {
    const uses = noUses();
    for (const read of reads) this.#note(read, uses);
    return this.#settled(uses);
  }

  /** Of the value that a declaration, a function as its result, or an expression has. */
  ofNode(node: ts.Node): ValueUses {
    if (isBinding(node)) return this.ofBinding(node);
    if (isFunction(node)) return this.#settled(this.#result(node));
    if (api.isPropertyAccessExpression(node)) return this.#settled(this.#property(node.name.text));
    const declaration = api.isIdentifier(node) ? this.#declarationOf(node) : undefined;
    return declaration ? this.ofBinding(declaration) : this.ofReads([node as ts.Expression]);
  }

  #settled(uses: ValueUses): ValueUses {
    for (let next = this.#waiting.pop(); next; next = this.#waiting.pop()) next();
    return uses;
  }

  #index(node: ts.Node): void {
    const method = isFunction(node) ? holderOf(node)?.name : undefined;
    if (method !== undefined) push(this.#methods, method, node as FunctionNode);
    if (api.isIdentifier(node)) {
      const declaration = this.#declarationOf(node);
      if (declaration && api.getNameOfDeclaration(declaration) !== node) push(this.#reads, declaration, node);
    } else if (api.isPropertyAccessExpression(node)) push(this.#accesses, node.name.text, node);
    else if (api.isShorthandPropertyAssignment(node)) this.#indexHeld(node.name.text, node.name);
    else if (api.isPropertyAssignment(node) && api.isIdentifier(node.name) && api.isIdentifier(node.initializer))
      this.#indexHeld(node.name.text, node.initializer);
    else if (api.isBindingElement(node) && api.isObjectBindingPattern(node.parent) && !node.dotDotDotToken) {
      const name = node.propertyName ?? node.name;
      if (api.isIdentifier(name)) push(this.#accesses, name.text, node);
    }
    api.forEachChild(node, (child) => this.#index(child));
  }

  /** A property that holds what is declared elsewhere. */
  #indexHeld(property: string, value: ts.Identifier): void {
    const declaration = this.#declarationOf(value);
    const held = declaration && api.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
    if (isFunction(held)) push(this.#methods, property, held);
  }

  #declarationOf(name: ts.Identifier): ts.Declaration | undefined {
    const [declaration] = identifierValueSymbol(this.program.checker, name)?.declarations ?? [];
    if (!declaration || !isImportBinding(declaration)) return declaration;
    const resolution = this.program.exports.importBinding(declaration);
    return resolution !== undefined && isResolvedBinding(resolution) ? resolution : declaration;
  }

  /** The uses under `key`, which `find` adds later. */
  #once<K>(all: Map<K, ValueUses>, key: K, find: (uses: ValueUses) => void): ValueUses {
    const known = all.get(key);
    if (known) return known;
    const uses = noUses();
    all.set(key, uses);
    this.#waiting.push(() => find(uses));
    return uses;
  }

  #binding(declaration: ts.Declaration): ValueUses {
    return this.#once(this.#ofBinding, declaration, (uses) => {
      if (isBinding(declaration)) {
        if (declaration.initializer && !api.isVariableDeclaration(declaration))
          this.#compared(declaration.initializer, uses.certain);
        this.#notePattern(declaration.name, uses);
      }
      for (const read of this.#reads.get(declaration) ?? []) this.#note(read, uses);
    });
  }

  #property(name: string): ValueUses {
    return this.#once(this.#ofProperty, name, (uses) => {
      for (const access of this.#accesses.get(name) ?? [])
        if (api.isBindingElement(access)) uses.same.add(this.#binding(access));
        else this.#note(access as ts.Expression, uses);
    });
  }

  /** `node` takes the value apart where it is a pattern. */
  #notePattern(node: ts.BindingName, uses: ValueUses): void {
    if (api.isIdentifier(node)) return;
    if (api.isArrayBindingPattern(node)) uses.certain.add("array");
    for (const element of node.elements) {
      if (!api.isBindingElement(element)) continue;
      const name = element.propertyName ?? element.name;
      if (element.dotDotDotToken) continue;
      if (api.isArrayBindingPattern(node)) elementsOf(uses).same.add(this.#binding(element));
      else if (api.isIdentifier(name)) propertyOf(uses, name.text).same.add(this.#binding(element));
    }
  }

  /** Adds what the code around `node` does with its value. */
  #note(node: ts.Expression, uses: ValueUses): void {
    const { parent } = node;
    if (isWrapper(parent) && parent.expression === node) this.#note(parent, uses);
    else if (api.isPropertyAccessExpression(parent)) this.#noteProperty(parent, uses);
    else if (api.isElementAccessExpression(parent)) this.#noteElement(parent, node, uses);
    else if (api.isCallExpression(parent) || api.isNewExpression(parent)) this.#noteCall(parent, node, uses);
    else if (api.isBinaryExpression(parent)) this.#noteOperator(parent, node, uses);
    else if (api.isPrefixUnaryExpression(parent) || api.isPostfixUnaryExpression(parent))
      if (parent.operator === SyntaxKind.ExclamationToken) uses.likely.add("boolean");
      else (parent.operator === SyntaxKind.PlusToken ? uses.likely : uses.certain).add("number");
    else if (api.isTypeOfExpression(parent)) this.#noteTypeOf(parent, uses);
    else if (api.isConditionalExpression(parent))
      if (parent.condition === node) uses.likely.add("boolean");
      else {
        this.#compared(parent.whenTrue === node ? parent.whenFalse : parent.whenTrue, uses.likely);
        this.#note(parent, uses);
      }
    else if (api.isIfStatement(parent) || api.isWhileStatement(parent) || api.isDoStatement(parent))
      uses.likely.add("boolean");
    else if (api.isVariableDeclaration(parent) && parent.initializer === node) {
      if (api.isIdentifier(parent.name)) uses.same.add(this.#binding(parent));
      this.#notePattern(parent.name, uses);
    } else if (api.isPropertyAssignment(parent) && parent.initializer === node) this.#stored(parent.name, uses);
    else if (api.isShorthandPropertyAssignment(parent)) this.#stored(parent.name, uses);
    else if (api.isThrowStatement(parent)) propertyOf(uses, "message").likely.add("string");
    else if (api.isSpreadAssignment(parent)) this.#noteCopy(parent.parent, uses);
    else if (api.isForInStatement(parent)) uses.likely.add("object");
    else if (api.isTemplateSpan(parent)) uses.likely.add("string");
    else if (api.isSpreadElement(parent)) uses.likely.add("array");
    else if (api.isForOfStatement(parent) && parent.expression === node) this.#noteLoop(parent, uses);
    else if (api.isSwitchStatement(parent))
      for (const clause of parent.caseBlock.clauses) {
        if (api.isCaseClause(clause)) this.#compared(clause.expression, uses.certain);
      }
    else if (api.isReturnStatement(parent) || (api.isArrowFunction(parent) && parent.body === node))
      this.#noteResult(node, uses);
  }

  /** `copy` has the properties of the value. */
  #noteCopy(copy: ts.Expression, uses: ValueUses): void {
    uses.likely.add("object");
    this.#note(copy, uses);
  }

  #stored(name: ts.Node, uses: ValueUses): void {
    if (api.isIdentifier(name) || api.isStringLiteral(name)) uses.same.add(this.#property(name.text));
  }

  #noteProperty(access: ts.PropertyAccessExpression, uses: ValueUses): void {
    const name = access.name.text;
    if (access.expression.getText() === "process.env") propertyOf(uses, name).certain.add("string");
    const call = api.isCallExpression(access.parent) && access.parent.expression === access ? access.parent : undefined;
    if (OF_TYPED_ARRAY.has(name)) uses.certain.add("Uint8Array");
    if (name === "length") uses.likely.add("sequence");
    else if (!call) this.#note(access, propertyOf(uses, name));
    else if (STRING_METHODS.has(name)) uses.certain.add("string");
    else if (DATE_METHOD.test(name)) uses.certain.add("date");
    else if (NUMBER_METHODS.has(name)) uses.certain.add("number");
    else if (ARRAY_METHODS.has(name) || SEQUENCE_METHODS.has(name)) this.#noteListCall(name, call, uses);
    else if (name === "call" || name === "apply") {
      uses.certain.add("function");
      this.#note(call, resultOf(uses));
    } else if (name !== "toString" && name !== "hasOwnProperty") this.#noteCallee(call, propertyOf(uses, name));
  }

  #noteListCall(name: string, call: ts.CallExpression, uses: ValueUses): void {
    if (ARRAY_METHODS.has(name)) uses.certain.add("array");
    else uses.likely.add("sequence");
    const [callback] = call.arguments;
    if (WITH_ELEMENT.has(name) && callback && isFunction(callback) && callback.parameters[0])
      elementsOf(uses).same.add(this.#binding(callback.parameters[0]));
    if (GIVES_ELEMENT.has(name)) this.#note(call, elementsOf(uses));
    if (!GIVES_LIST.has(name)) return;
    const list = noUses();
    this.#note(call, list);
    uses.same.add(list);
  }

  #noteElement(access: ts.ElementAccessExpression, node: ts.Expression, uses: ValueUses): void {
    const { argumentExpression: key } = access;
    if (key === node) {
      const holders = objectsOf(this.program.known.expression(access.expression));
      const isNamed = holders.length > 0 && holders.every(({ isIterable }) => !isIterable);
      uses.likely.add(isNamed ? "string" : "number");
      return;
    }
    if (api.isStringLiteralLike(key)) {
      this.#note(access, propertyOf(uses, key.text));
      return;
    }
    const { types } = this.program.known.expression(key);
    uses.likely.add(types.has("string") && ![...types].some(isNumber) ? "object" : "sequence");
    this.#note(access, elementsOf(uses));
  }

  #noteCall(call: ts.CallExpression | ts.NewExpression, node: ts.Expression, uses: ValueUses): void {
    if (call.expression === node) {
      this.#noteCallee(call, uses);
      return;
    }
    if (api.isPropertyAccessExpression(call.expression) && DATE_METHOD.test(call.expression.name.text))
      uses.certain.add("number");
    const position = (call.arguments ?? []).findIndex((each) => each === node);
    if (position < 0) return;
    for (const { origin } of objectsOf(this.program.known.expression(call.expression)))
      if (origin.at === "Object.assign") this.#noteCopy(call, uses);
      else if (typeof origin.at === "string") noteBuiltIn(origin.at, position, uses);
    for (const callee of this.#calleesOf(call)) {
      const fn = api.isClassLike(callee) ? callee.members.find(api.isConstructorDeclaration) : callee;
      const parameter = isFunction(fn) ? fn.parameters[position] : undefined;
      if (parameter && !parameter.dotDotDotToken) uses.same.add(this.#binding(parameter));
    }
  }

  /** `call` calls the value. */
  #noteCallee(call: ts.CallExpression | ts.NewExpression, uses: ValueUses): void {
    uses.certain.add("function");
    this.#note(call, resultOf(uses));
    call.arguments?.forEach((argument, position) => {
      const functions = objectsOf(this.program.known.expression(argument)).map(({ origin }) => origin.at);
      for (const fn of functions)
        if (typeof fn !== "string" && isFunction(fn))
          uses.callbacks.push({ position, parameters: givenTo(fn).map((each) => this.#binding(each)) });
    });
  }

  /** The functions and classes that the call can reach; where the analysis knows none, the only one with that name. */
  #calleesOf({ expression, arguments: given }: ts.CallExpression | ts.NewExpression): readonly ts.Node[] {
    const count = given?.length ?? 0;
    const known = objectsOf(this.program.known.expression(expression)).map(({ origin }) => origin.at);
    if (known.length > 0) return known.filter((at) => typeof at !== "string");
    if (api.isPropertyAccessExpression(expression)) {
      const named = this.#methods.get(expression.name.text) ?? [];
      const fitting = new Set(named.filter(({ parameters }) => parameters.length >= count));
      return fitting.size === 1 ? [...fitting] : [];
    }
    const fn =
      expression.kind === SyntaxKind.ThisKeyword &&
      api.findAncestor(expression, (node) => isFunction(node) && !api.isArrowFunction(node));
    const holder = fn ? holderOf(fn as FunctionNode)?.of : expression;
    const declaration = holder && api.isIdentifier(holder) ? this.#declarationOf(holder) : holder;
    const made = declaration && api.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
    return made ? [made] : [];
  }

  #noteOperator(
    { left, right, operatorToken, parent }: ts.BinaryExpression,
    node: ts.Expression,
    uses: ValueUses,
  ): void {
    const operator = operatorToken.kind;
    const other = node === left ? right : left;
    if (BITWISE.has(operator)) uses.isBits = true;
    if (ARITHMETIC.has(operator)) uses.certain.add("number");
    else if (ADDITION.has(operator)) this.#noteAddition(other, uses);
    else if (EQUALITY.has(operator)) this.#compared(other, uses.certain);
    else if (ORDER.has(operator)) {
      this.#compared(other, uses.certain);
      uses.likely.add("number");
    } else if (EITHER.has(operator)) {
      if (node === left) uses.likely.add("boolean");
      if (node === left && operator !== SyntaxKind.AmpersandAmpersandToken) this.#compared(right, uses.certain);
      if (node === right || operator !== SyntaxKind.AmpersandAmpersandToken)
        this.#note(node.parent as ts.Expression, uses);
    } else if (operator === SyntaxKind.InstanceOfKeyword && node === left) {
      if (isAnswer(node.parent)) return;
      for (const { origin } of objectsOf(this.program.known.expression(right)))
        if (origin.at === "Date") uses.certain.add("date");
        else if (typeof origin.at === "string" && isTypedArray(origin.at)) uses.certain.add(origin.at);
    } else if (operator === SyntaxKind.InKeyword && node === right) uses.likely.add("object");
    else if (operator === SyntaxKind.CommaToken) {
      if (node === right) this.#note(node.parent as ts.Expression, uses);
    } else if (operator === SyntaxKind.EqualsToken) {
      if (node === left) {
        this.#compared(right, uses.likely);
        if (api.isBinaryExpression(right) && BITWISE.has(right.operatorToken.kind)) uses.isBits = true;
        return;
      }
      if (api.isPropertyAccessExpression(left)) uses.same.add(this.#property(left.name.text));
      const declaration = api.isIdentifier(left) ? this.#declarationOf(left) : undefined;
      if (declaration) uses.same.add(this.#binding(declaration));
      if (!api.isExpressionStatement(parent)) this.#note(node.parent as ts.Expression, uses);
    }
  }

  #noteAddition(other: ts.Expression, uses: ValueUses): void {
    this.#compared(other, uses.likely);
    if (api.isPropertyAccessExpression(other)) uses.same.add(this.#property(other.name.text));
  }

  /** `typeof x === "string"` */
  #noteTypeOf(node: ts.TypeOfExpression, uses: ValueUses): void {
    const { parent } = node;
    if (!api.isBinaryExpression(parent)) return;
    const other = parent.left === node ? parent.right : parent.left;
    if (!api.isStringLiteral(other)) return;
    const { text } = other;
    if (text === "object") uses.likely.add(text);
    else if (isAnswer(parent)) return;
    else if (text === "string" || text === "number" || text === "boolean" || text === "function")
      uses.certain.add(text);
  }

  #noteLoop({ initializer }: ts.ForOfStatement, uses: ValueUses): void {
    uses.likely.add("array");
    if (!api.isVariableDeclarationList(initializer)) return;
    const [variable] = initializer.declarations;
    if (api.isIdentifier(variable!.name)) elementsOf(uses).same.add(this.#binding(variable!));
    this.#notePattern(variable!.name, elementsOf(uses));
  }

  /** `node` is what a function returns. */
  #noteResult(node: ts.Expression, uses: ValueUses): void {
    const fn = api.findAncestor(node, isFunction);
    if (!fn || fn.asteriskToken || api.getCombinedModifierFlags(fn) & api.ModifierFlags.Async) return;
    uses.same.add(this.#result(fn));
  }

  #result(fn: FunctionNode): ValueUses {
    return this.#once(this.#ofResult, fn, (uses) => {
      const name = holderOf(fn)?.name;
      const byName = (name === undefined ? undefined : this.#accesses.get(name))?.map(({ parent }) => parent) ?? [];
      for (const call of new Set([...this.program.known.flow.functions.callersOf(fn), ...byName]))
        if (api.isCallExpression(call)) this.#note(call, uses);
    });
  }

  /**
   * What a comparison with `other`, or `other` in the place of the value, tells of its kind. A sum with an unknown value
   * can be a text for the analysis, even where it starts as a number: only the number counts then.
   */
  #compared(other: ts.Expression, kinds: Set<Kind> | Set<LikelyKind>): void {
    const { types, open } = this.program.known.expression(other);
    if (open) return;
    const hasNumber = [...types].some(isNumber);
    if (hasNumber) kinds.add("number");
    for (const type of types) {
      if ((type === "string" && !hasNumber) || type === "boolean") kinds.add(type);
      else if (typeof type !== "string" && isTypedArray(type.name)) kinds.add(type.name);
      else if (typeof type !== "string" && type.isIterable) kinds.add("array");
    }
  }
}

/** The parameters that take one argument each. */
export const givenTo = ({ parameters }: FunctionNode): ts.ParameterDeclaration[] =>
  parameters.filter(({ dotDotDotToken }) => !dotDotDotToken);

/** The property that holds the function, and the class or the expression whose property it is, where one is written. */
function holderOf(fn: FunctionNode): { readonly name: string; readonly of?: ts.Node } | undefined {
  const { parent } = fn;
  if (api.isMethodDeclaration(fn) || api.isPropertyAssignment(parent)) {
    const { name } = api.isMethodDeclaration(fn) ? fn : (parent as ts.PropertyAssignment);
    return api.isIdentifier(name) ? { name: name.text, of: api.isClassLike(parent) ? parent : undefined } : undefined;
  }
  if (!api.isBinaryExpression(parent) || parent.right !== fn || !api.isPropertyAccessExpression(parent.left))
    return undefined;
  return { name: parent.left.name.text, of: parent.left.expression };
}

function push<K, V>(lists: Map<K, V[]>, key: K, value: V): void {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
}
