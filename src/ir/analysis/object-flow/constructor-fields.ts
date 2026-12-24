// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Which fields a constructor always gives its object.
import { ts } from "../../../ts-api.js";

/** What runs on a new object, in order, for a class without a parent or a constructor function. */
export interface Start {
  readonly fields?: readonly ts.PropertyDeclaration[];
  readonly parameters?: readonly ts.ParameterDeclaration[];
  readonly body?: ts.Block;
}

/**
 * What a call in a constructor runs on the new object, where it does nothing else with it: the functions that can be
 * called, or undefined where that is not known.
 */
type Helpers = (callee: ts.Expression, isMethod: boolean) => readonly ts.Node[] | undefined;

/**
 * The fields that are stored before anything else can see the new object: those of the class and of the leading
 * statements, up to the first code that hands out `this` or can leave.
 * A function that is called on `this` counts as code of the constructor. Undefined where a call finds no function, so
 * that the constructor never ends.
 */
export function fieldsFromTheStart(
  { fields = [], parameters = [], body }: Start,
  helpers: Helpers,
): ReadonlySet<string> | undefined {
  let stored = new Set<string>();
  let isFinished = true;
  /** Fields that the code reads before it has stored them. */
  const early = new Set<string>();
  const store = (name: string): void => {
    if (!early.has(name)) stored.add(name);
  };
  /** False where `this` is handed out or the constructor can leave. */
  const scan = (node: ts.Node): boolean => {
    if (node.kind === ts.SyntaxKind.SuperKeyword || ts.isReturnStatement(node)) return false;
    if (ts.isCallExpression(node) && callOnThis(node)) {
      // Code around it may skip the call, and with it what it stores.
      const before = new Set(stored);
      const goesOn = runsHelper(node);
      stored = before;
      return goesOn !== false;
    }
    if (isFieldOfThis(node)) {
      if (ts.isCallExpression(node.parent) && node.parent.expression === node) return false;
      if (!stored.has(node.name.text)) early.add(node.name.text);
      return true;
    }
    if (node.kind === ts.SyntaxKind.ThisKeyword) return false;
    if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) return true;
    return ts.forEachChild(node, (child) => !scan(child)) !== true;
  };

  /** The functions being walked, which may call one another. */
  const walked = new Set<ts.Node>();
  /** Whether the code after the call sees an object that nothing else has: undefined where the call never returns. */
  const runsHelper = (node: ts.CallExpression): boolean | undefined => {
    const { callee, passed, isMethod } = callOnThis(node)!;
    if (!(isMethod || scan(callee)) || !passed.every(scan)) return false;
    const functions = helpers(callee, isMethod);
    if (functions?.length === 0) return undefined;
    const [fn, ...others] = functions ?? [];
    if (!fn || others.length > 0 || walked.has(fn) || !ts.isFunctionLike(fn)) return false;
    const { parameters, body, asteriskToken } = fn as ts.FunctionDeclaration;
    if (!body || !ts.isBlock(body) || asteriskToken || ts.isArrowFunction(fn) || isAsync(fn)) return false;
    walked.add(fn);
    const goesOn = scanBody(parameters, body);
    walked.delete(fn);
    return goesOn;
  };
  function scanBody(parameters: readonly ts.ParameterDeclaration[], body: ts.Block | undefined): boolean {
    if (!parameters.every(scan)) return false;
    for (const statement of body?.statements ?? []) {
      let value: ts.Node = ts.isExpressionStatement(statement) ? statement.expression : statement;
      const targets: string[] = [];
      while (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const { left } = value;
        if (isFieldOfThis(left)) targets.push(left.name.text);
        else if (!scan(left)) return false;
        value = value.right;
      }
      const goesOn = ts.isCallExpression(value) && callOnThis(value) ? runsHelper(value) : scan(value);
      if (goesOn === undefined) isFinished = false;
      if (!goesOn) return false;
      targets.forEach(store);
    }
    return true;
  }

  for (const { name, initializer } of fields) {
    if (!scan(name) || (initializer && !scan(initializer))) return stored;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isPrivateIdentifier(name)) store(name.text);
  }
  scanBody(parameters, body);
  return isFinished ? stored : undefined;
}

const isFieldOfThis = (node: ts.Node): node is ts.PropertyAccessExpression =>
  ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword;

/** `callee.call(this, …)`, `callee.apply(this, …)` or `this.callee(…)`, and what it passes on besides `this`. */
function callOnThis(call: ts.CallExpression) {
  const { expression, arguments: passed } = call;
  if (!ts.isPropertyAccessExpression(expression) || ts.isOptionalChain(call)) return undefined;
  if (expression.expression.kind === ts.SyntaxKind.ThisKeyword) return { callee: expression, passed, isMethod: true };
  const isCall = expression.name.text === "call" || expression.name.text === "apply";
  if (!isCall || passed[0]?.kind !== ts.SyntaxKind.ThisKeyword) return undefined;
  return { callee: expression.expression, passed: passed.slice(1), isMethod: isFieldOfThis(expression.expression) };
}

const isAsync = (fn: ts.SignatureDeclaration): boolean =>
  (ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async) !== 0;
