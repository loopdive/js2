// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What the source of a file shows of the values its parameters and variables get, for a guess (`guessed-texts.ts`):
 * the calls spelled with a function's name, the stores spelled with a variable's. Another binding of that name makes a
 * guess worse, not the program wrong.
 */
import { stripParens } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

type Call = ts.CallExpression | ts.NewExpression;

/** What a variable may hold: a value, an element of one, or a count a `for` loop reaches. */
type Store =
  | { readonly kind: "value" | "element"; readonly expression: ts.Expression }
  | { readonly kind: "counts"; readonly counts: readonly number[] };

export interface FileValues {
  readonly functionsNamed: (name: string) => readonly ts.FunctionLikeDeclaration[];
  readonly callsOf: (made: ts.SignatureDeclaration) => readonly Call[];
  readonly storesInto: (declaration: ts.Node, name: string) => readonly Store[];
}

/** A `for` loop that counts further has no guess for each of its steps. */
const MAX_COUNTS = 64;

const known = new WeakMap<ts.SourceFile, FileValues>();

export function valuesOf(file: ts.SourceFile): FileValues {
  let values = known.get(file);
  if (!values) known.set(file, (values = collected(file)));
  return values;
}

function collected(file: ts.SourceFile): FileValues {
  const functions = new Map<string, ts.FunctionLikeDeclaration[]>();
  const calls = new Map<string, Call[]>();
  /** The calls whose callee is a value: `make(x)(text)`, or a parameter. */
  const valueCalls: Call[] = [];
  /** The names of what calls pass on. */
  const passed = new Set<string>();
  const declared = new Map<string, ts.VariableDeclaration[]>();
  const assigned = new Map<string, ts.Expression[]>();
  const visit = (node: ts.Node): void => {
    if (isFunctionWithBody(node)) {
      const name = nameOf(node);
      if (name !== undefined) add(functions, name, node);
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = stripParens(node.expression);
      if (ts.isIdentifier(callee)) add(calls, callee.text, node);
      else if (ts.isPropertyAccessExpression(callee)) add(calls, callee.name.text, node);
      if (ts.isCallExpression(callee) || (ts.isIdentifier(callee) && isParameterName(callee))) valueCalls.push(node);
      for (const argument of node.arguments ?? []) if (ts.isIdentifier(argument)) passed.add(argument.text);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) add(declared, node.name.text, node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const target = stripParens(node.left);
      if (ts.isIdentifier(target)) add(assigned, target.text, node.right);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return {
    functionsNamed: (name) => functions.get(name) ?? [],
    callsOf: (made) => {
      const direct = callAround(made);
      if (direct) return [direct];
      const name = nameOf(made);
      const named = (name !== undefined && calls.get(name)) || [];
      return name === undefined || passed.has(name) ? [...named, ...valueCalls] : named;
    },
    storesInto: (declaration, name) => [
      ...(declared.get(name) ?? []).filter((other) => sharesFunction(other, declaration)).flatMap(declaredValue),
      ...(assigned.get(name) ?? []).map((expression) => ({ kind: "value", expression }) as const),
    ],
  };
}

function add<V>(lists: Map<string, V[]>, name: string, value: V): void {
  const list = lists.get(name);
  if (list) list.push(value);
  else lists.set(name, [value]);
}

const isFunctionWithBody = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionLike(node) && (node as Partial<ts.FunctionLikeDeclaration>).body !== undefined;

function withParens(node: ts.Node): ts.Node {
  let value = node;
  while (ts.isParenthesizedExpression(value.parent)) value = value.parent;
  return value;
}

/** The call of the function where it stands: `((a) => …)(1)`. */
function callAround(made: ts.SignatureDeclaration): ts.CallExpression | undefined {
  const callee = withParens(made);
  return ts.isCallExpression(callee.parent) && callee.parent.expression === callee ? callee.parent : undefined;
}

/** The name that calls of the function use: its own, or that of the variable or member it is stored in. */
function nameOf(made: ts.SignatureDeclaration): string | undefined {
  if (made.name && ts.isIdentifier(made.name)) return made.name.text;
  const value = withParens(made);
  const { parent } = value;
  if ((ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) && ts.isIdentifier(parent.name))
    return parent.name.text;
  if (!ts.isBinaryExpression(parent) || parent.right !== value) return undefined;
  const target = stripParens(parent.left);
  return ts.isIdentifier(target) ? target.text : ts.isPropertyAccessExpression(target) ? target.name.text : undefined;
}

/** The expressions that calls of the function answer. */
export function answersOf({ body }: ts.FunctionLikeDeclaration): readonly ts.Expression[] {
  if (!body) return [];
  if (!ts.isBlock(body)) return [body];
  const answers: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node) && node.expression) answers.push(node.expression);
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  visit(body);
  return answers;
}

/** The array whose elements a callback gets: `list.forEach(callback)`. */
export function elementsPassedTo(made: ts.SignatureDeclaration): ts.Expression | undefined {
  const { parent } = made;
  return ts.isCallExpression(parent) &&
    parent.arguments[0] === (made as ts.Node) &&
    ts.isPropertyAccessExpression(parent.expression) &&
    ["forEach", "map", "every", "some"].includes(parent.expression.name.text)
    ? parent.expression.expression
    : undefined;
}

const isParameterName = (name: ts.Identifier): boolean => {
  const binding = bindingOf(name);
  return binding !== undefined && ts.isParameter(binding);
};

/** The parameter or the first declaration of the variable that `name` means. */
export function bindingOf(name: ts.Identifier): ts.ParameterDeclaration | ts.VariableDeclaration | undefined {
  const isIt = (node: ts.Node): boolean =>
    (ts.isParameter(node) || ts.isVariableDeclaration(node)) &&
    ts.isIdentifier(node.name) &&
    node.name.text === name.text;
  const variable = (node: ts.Node): ts.VariableDeclaration | undefined =>
    ts.isVariableDeclaration(node) && isIt(node)
      ? node
      : ts.isFunctionLike(node)
        ? undefined
        : ts.forEachChild(node, variable);
  for (let scope: ts.Node = name.parent; scope; scope = scope.parent) {
    if (ts.isSourceFile(scope)) return ts.forEachChild(scope, variable);
    if (!ts.isFunctionLike(scope)) continue;
    const found = scope.parameters.find(isIt) ?? ts.forEachChild(scope, variable);
    if (found) return found;
  }
  return undefined;
}

/** Two `var`s of a name in one function are one variable: `for (var a of b) …; for (var a of c) …`. */
const sharesFunction = (a: ts.Node, b: ts.Node): boolean =>
  ts.findAncestor(a, ts.isFunctionLike) === ts.findAncestor(b, ts.isFunctionLike);

/** What the declaration itself stores. */
function declaredValue(declaration: ts.VariableDeclaration): readonly Store[] {
  const { initializer, parent: list } = declaration;
  const loop = list.parent;
  if (ts.isForOfStatement(loop)) return [{ kind: "element", expression: loop.expression }];
  if (!initializer) return [];
  const counts = ts.isForStatement(loop) ? countsOf(initializer, loop) : undefined;
  return [counts ? { kind: "counts", counts } : { kind: "value", expression: initializer }];
}

/** The counts of `for (var i = 0; i < 8; i++)`. */
function countsOf(initializer: ts.Expression, { condition }: ts.ForStatement): readonly number[] | undefined {
  if (!condition || !ts.isBinaryExpression(condition)) return undefined;
  const { left, operatorToken, right } = condition;
  if (!ts.isIdentifier(left) || !ts.isNumericLiteral(initializer) || !ts.isNumericLiteral(right)) return undefined;
  const isUpTo = operatorToken.kind === ts.SyntaxKind.LessThanEqualsToken;
  if (!isUpTo && operatorToken.kind !== ts.SyntaxKind.LessThanToken) return undefined;
  const first = Number(initializer.text);
  const length = Number(right.text) - first + (isUpTo ? 1 : 0);
  return length > 0 && length <= MAX_COUNTS ? Array.from({ length }, (_, step) => first + step) : undefined;
}
