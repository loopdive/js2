// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The texts that arguments of `eval` or `Function` are likely to have where they are no constants, made by evaluating
 * them as far as their expressions show: constants, `+`, what a variable got last before the call, a counter, the
 * `toString` of an object literal. A guess: the code that uses one compares the argument with it when it runs.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { resolvesToSourceBinding } from "../analysis/ast-scope.js";

/** A primitive, or the object literal an expression makes. */
type Value = string | number | boolean | null | undefined | ts.ObjectLiteralExpression;

class Unknown extends Error {}

/** Undefined where an expression has a form that is not evaluated. */
export function guessedTexts(passed: readonly ts.Expression[], site: ts.Node): readonly string[] | undefined {
  const evaluation = new Evaluation(site);
  try {
    const values = passed.map((argument) => evaluation.value(argument));
    return values.map((value) => evaluation.text(value));
  } catch (error) {
    if (error instanceof Unknown) return undefined;
    throw error;
  }
}

class Evaluation {
  /** What the evaluated code stored so far. */
  private readonly stored = new Map<string, Value>();
  /** A `toString` that calls itself has no text. */
  private depth = 0;

  constructor(private readonly site: ts.Node) {}

  value(expression: ts.Expression): Value {
    const node = skipOuterExpressions(expression);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isObjectLiteralExpression(node)) return node;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isIdentifier(node)) return this.held(node);
    if (ts.isBinaryExpression(node)) return this.binary(node);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.PlusPlusToken) {
      const { operand } = node;
      const before = ts.isIdentifier(operand) ? this.held(operand) : undefined;
      if (typeof before !== "number") throw new Unknown();
      return this.store(operand as ts.Identifier, before + 1);
    }
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.arguments?.length === 1 && wrapsArgument(node))
      return this.value(node.arguments[0]!);
    throw new Unknown();
  }

  text(value: Value): string {
    if (typeof value !== "object" || value === null) return String(value);
    if (value.properties.length === 0) return "[object Object]";
    const method = value.properties.find((property) => property.name?.getText() === "toString");
    const declared = method && ts.isPropertyAssignment(method) ? skipOuterExpressions(method.initializer) : method;
    if (!declared || !(ts.isFunctionExpression(declared) || ts.isMethodDeclaration(declared))) throw new Unknown();
    if (++this.depth > 8) throw new Unknown();
    for (const statement of declared.body?.statements ?? []) {
      if (ts.isReturnStatement(statement) && statement.expression) return this.text(this.value(statement.expression));
      if (!ts.isExpressionStatement(statement)) throw new Unknown();
      this.value(statement.expression);
    }
    throw new Unknown();
  }

  private binary({ left, operatorToken, right }: ts.BinaryExpression): Value {
    if (operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(left))
      return this.store(left, this.value(right));
    if (operatorToken.kind !== ts.SyntaxKind.PlusToken) throw new Unknown();
    const [first, second] = [this.value(left), this.value(right)];
    return typeof first === "number" && typeof second === "number"
      ? first + second
      : this.text(first) + this.text(second);
  }

  private store({ text }: ts.Identifier, value: Value): Value {
    this.stored.set(text, value);
    return value;
  }

  private held(name: ts.Identifier): Value {
    if (this.stored.has(name.text)) return this.stored.get(name.text);
    if (name.text === "undefined") return undefined;
    const declaration = varOf(name);
    if (!declaration) throw new Unknown();
    const { initializer, pos } = declaration;
    const first = initializer && pos < this.site.pos ? initializer : undefined;
    const last = lastAssignedBefore(this.site, name.text) ?? first;
    return this.store(name, last && this.value(last));
  }
}

/** `Object(x)`, `new Object(x)` or `new String(x)`: the text of the object is that of `x`. */
const wrapsArgument = ({ expression }: ts.CallExpression | ts.NewExpression): boolean =>
  ts.isIdentifier(expression) && ["Object", "String"].includes(expression.text) && !resolvesToSourceBinding(expression);

/** The first `var` of the name in its file. */
function varOf(name: ts.Identifier): ts.VariableDeclaration | undefined {
  const find = (node: ts.Node): ts.VariableDeclaration | undefined =>
    ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name.text
      ? node
      : ts.forEachChild(node, find);
  return find(name.getSourceFile());
}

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
