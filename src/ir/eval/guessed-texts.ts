// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The texts that arguments of `eval` or `Function` are likely to have where they are no constants, made by evaluating
 * them as far as their expressions show. Where the source leaves a choice (which call passed a parameter, which store
 * a variable holds, which element a loop has reached), each way through the choices gives a text of its own
 * (`choices.ts`). All are guesses: the code that uses one compares the argument with it when it runs.
 */
import { stripParens, skipOuterExpressions } from "../../shared/binding-writes.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { ts } from "../../ts-api.js";
import { resolvesToSourceBinding } from "../analysis/ast-scope.js";
import { type Choose, everyChoice, NoSuchWay } from "./choices.js";
import { answersOf, bindingOf, elementsPassedTo, type FileValues, valuesOf } from "./file-values.js";

/** The elements of an array, each evaluated only where it is chosen. */
class List {
  constructor(readonly elements: readonly (() => Value)[]) {}
}

/** A primitive, the object literal an expression makes, or a list. */
type Value = string | number | boolean | null | undefined | ts.ObjectLiteralExpression | List;

/** What the names of a called function's parameters hold. */
type Frame = ReadonlyMap<ts.Node, Value>;

const NO_FRAME: Frame = new Map();

/** Calls and `toString` methods in one another: one that calls itself has no text. */
const MAX_DEPTH = 8;

/** The texts of the arguments `passed` at `site`, the likeliest first; none where an expression has another form. */
export function guessedTexts(passed: readonly ts.Expression[], site: ts.Node): readonly (readonly string[])[] {
  const values = valuesOf(site.getSourceFile());
  const found = new Map<string, readonly string[]>();
  for (const texts of everyChoice((choose) => {
    const evaluation = new Evaluation(site, values, choose);
    return passed.map((argument) => evaluation.value(argument)).map((value) => evaluation.text(value));
  }))
    found.set(JSON.stringify(texts), texts);
  return [...found.values()];
}

/** More texts than this at one site are a table of programs, which each would join the compiled one. */
const MAX_TEXTS = 16;
/** (#9264) The table one file may have: its `Function` sites share it. */
const MAX_TEXTS_OF_FILE = 128;

/** (#8907) The texts of a `Function` site whose function each is a script of its own, where the file has only few. */
export function fewGuessedTexts(site: ts.CallExpression | ts.NewExpression): readonly (readonly string[])[] {
  const passed = site.arguments ?? [];
  if (passed.length === 0 || passed.some(ts.isSpreadElement)) return [];
  const texts = guessedTexts(passed, site);
  const isFew = () => texts.length * nodesOf(site.getSourceFile(), isFunctionSite).length <= MAX_TEXTS_OF_FILE;
  return texts.length <= MAX_TEXTS || isFew() ? texts : [];
}

const isFunctionSite = (node: ts.Node): node is ts.CallExpression | ts.NewExpression =>
  (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === "Function";

/** One way through the choices. */
class Evaluation {
  /** What the evaluated code stored so far, by the binding's declarations. */
  private readonly stored = new Map<ts.Node, Value>();
  /** The call that each function around the site runs for. */
  private readonly callers = new Map<ts.Node, ts.CallExpression | ts.NewExpression>();
  private readonly beingHeld = new Set<ts.Node>();
  private frame = NO_FRAME;
  private depth = 0;

  constructor(
    private readonly site: ts.Node,
    private readonly values: FileValues,
    private readonly choose: Choose,
  ) {}

  value(expression: ts.Expression): Value {
    const node = skipOuterExpressions(expression);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isObjectLiteralExpression(node)) return node;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isIdentifier(node)) return this.held(node);
    if (ts.isBinaryExpression(node)) return this.binary(node);
    if (ts.isTemplateExpression(node)) return this.template(node);
    if (ts.isArrayLiteralExpression(node)) return this.list(node);
    if (ts.isConditionalExpression(node)) return this.value(this.choose([node.whenTrue, node.whenFalse]));
    if (ts.isElementAccessExpression(node)) return this.element(node);
    if (ts.isPropertyAccessExpression(node)) return this.member(node);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.PlusPlusToken) {
      const { operand } = node;
      const before = ts.isIdentifier(operand) ? this.held(operand) : undefined;
      if (typeof before !== "number") throw new NoSuchWay();
      return this.store(operand as ts.Identifier, before + 1);
    }
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.arguments?.length === 1 && wrapsArgument(node))
      return this.value(node.arguments[0]!);
    if (ts.isCallExpression(node)) return this.called(node);
    throw new NoSuchWay();
  }

  text(value: Value): string {
    if (value instanceof List) throw new NoSuchWay();
    if (typeof value !== "object" || value === null) return String(value);
    if (value.properties.length === 0) return "[object Object]";
    const method = value.properties.find((property) => property.name?.getText() === "toString");
    const declared = method && ts.isPropertyAssignment(method) ? skipOuterExpressions(method.initializer) : method;
    if (!declared || !(ts.isFunctionExpression(declared) || ts.isMethodDeclaration(declared))) throw new NoSuchWay();
    return this.below(NO_FRAME, () => {
      for (const statement of declared.body?.statements ?? []) {
        if (ts.isReturnStatement(statement) && statement.expression) return this.text(this.value(statement.expression));
        if (!ts.isExpressionStatement(statement)) throw new NoSuchWay();
        this.value(statement.expression);
      }
      throw new NoSuchWay();
    });
  }

  private binary({ left, operatorToken, right }: ts.BinaryExpression): Value {
    if (operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(left))
      return this.store(left, this.value(right));
    if (operatorToken.kind !== ts.SyntaxKind.PlusToken) throw new NoSuchWay();
    const [first, second] = [this.value(left), this.value(right)];
    return typeof first === "number" && typeof second === "number"
      ? first + second
      : this.text(first) + this.text(second);
  }

  private template({ head, templateSpans }: ts.TemplateExpression): string {
    return templateSpans.reduce(
      (text, { expression, literal }) => text + this.text(this.value(expression)) + literal.text,
      head.text,
    );
  }

  private list({ elements }: ts.ArrayLiteralExpression): List {
    const { frame } = this;
    return new List(
      elements.map((element) => () => {
        const { expression, isSpread } = ts.isSpreadElement(element)
          ? { expression: element.expression, isSpread: true }
          : { expression: element, isSpread: false };
        const value = this.below(frame, () => this.value(expression));
        return isSpread ? this.oneOf(value) : value;
      }),
    );
  }

  private oneOf(value: Value): Value {
    if (typeof value === "string") return this.choose([...value]);
    if (!(value instanceof List)) throw new NoSuchWay();
    return this.choose(value.elements)();
  }

  private element({ expression, argumentExpression }: ts.ElementAccessExpression): Value {
    const [of, key] = [this.value(expression), skipOuterExpressions(argumentExpression)];
    if (of instanceof List && ts.isNumericLiteral(key)) return of.elements[Number(key.text)]?.();
    return this.oneOf(of);
  }

  private member({ expression, name }: ts.PropertyAccessExpression): Value {
    const of = this.value(expression);
    if (typeof of !== "object" || of === null || of instanceof List) throw new NoSuchWay();
    const property = of.properties.find((candidate) => candidate.name?.getText() === name.text);
    if (!property || !ts.isPropertyAssignment(property)) throw new NoSuchWay();
    return this.value(property.initializer);
  }

  /** What a call of a function of the file answers. */
  private called(call: ts.CallExpression): Value {
    const callee = stripParens(call.expression);
    const functions = ts.isIdentifier(callee) ? this.values.functionsNamed(callee.text) : [];
    const made = this.choose(functions);
    const passed = new Map(
      made.parameters.map((parameter, place) => [parameter, this.argument(parameter, call.arguments[place])]),
    );
    return this.below(passed, () => this.value(this.choose(answersOf(made))));
  }

  private argument({ initializer, dotDotDotToken }: ts.ParameterDeclaration, passed: ts.Expression | undefined): Value {
    if (dotDotDotToken || (passed && ts.isSpreadElement(passed))) throw new NoSuchWay();
    const value = passed && this.value(passed);
    return value === undefined && initializer ? this.value(initializer) : value;
  }

  private below<R extends Value>(frame: Frame, run: () => R): R {
    if (this.depth === MAX_DEPTH) throw new NoSuchWay();
    const before = this.frame;
    this.depth++;
    this.frame = frame;
    try {
      return run();
    } finally {
      this.frame = before;
      this.depth--;
    }
  }

  private store(name: ts.Identifier, value: Value): Value {
    this.stored.set(bindingOf(name) ?? name.getSourceFile(), value);
    return value;
  }

  private held(name: ts.Identifier): Value {
    const binding = bindingOf(name);
    if (!binding) {
      if (name.text === "undefined") return undefined;
      throw new NoSuchWay();
    }
    if (this.frame.has(binding)) return this.frame.get(binding);
    if (this.stored.has(binding)) return this.stored.get(binding);
    if (this.beingHeld.has(binding)) throw new NoSuchWay();
    this.beingHeld.add(binding);
    try {
      return this.store(name, ts.isParameter(binding) ? this.passedTo(binding) : this.lastStored(name, binding));
    } finally {
      this.beingHeld.delete(binding);
    }
  }

  /** The value of the parameter in the call that its function runs for. */
  private passedTo(parameter: ts.ParameterDeclaration): Value {
    const { parent: owner } = parameter;
    const place = owner.parameters.indexOf(parameter);
    const elements = elementsPassedTo(owner);
    if (elements && place === 0) return this.oneOf(this.value(elements));
    const call = this.callers.get(owner) ?? this.choose(this.values.callsOf(owner));
    this.callers.set(owner, call);
    return this.argument(parameter, call.arguments?.[place]);
  }

  /** What the variable `declaration` holds at the site: what the statements before it stored last, or any other store. */
  private lastStored(name: ts.Identifier, declaration: ts.Node): Value {
    const last = lastAssignedBefore(this.site, name.text);
    const stores = this.values.storesInto(declaration, name.text);
    const shown = last ? [{ kind: "value", expression: last } as const, ...stores] : stores;
    if (shown.length === 0) return undefined;
    const chosen = this.choose(shown);
    if (chosen.kind === "counts") return this.choose(chosen.counts);
    const value = this.value(chosen.expression);
    return chosen.kind === "element" ? this.oneOf(value) : value;
  }
}

/** `Object(x)`, `new Object(x)` or `new String(x)`: the text of the object is that of `x`. */
const wrapsArgument = ({ expression }: ts.CallExpression | ts.NewExpression): boolean =>
  ts.isIdentifier(expression) && ["Object", "String"].includes(expression.text) && !resolvesToSourceBinding(expression);

/** What the last plain assignment to `name` among the statements before `site`, in its own list, stores. */
function lastAssignedBefore(site: ts.Node, name: string): ts.Expression | undefined {
  const statement = ts.findAncestor(site, ts.isStatement);
  const list = statement?.parent;
  if (!list || !(ts.isSourceFile(list) || ts.isBlock(list))) return undefined;
  for (const { expression } of list.statements
    .slice(0, list.statements.indexOf(statement))
    .filter(ts.isExpressionStatement)
    .reverse())
    if (ts.isBinaryExpression(expression) && isPlainStoreInto(expression, name)) return expression.right;
  return undefined;
}

const isPlainStoreInto = ({ left, operatorToken }: ts.BinaryExpression, name: string): boolean =>
  operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(left) && left.text === name;
