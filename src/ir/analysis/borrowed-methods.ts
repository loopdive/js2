// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Methods that variables take: `var has = Object.prototype.hasOwnProperty`, `const { slice } = []`. By spelling, without
 * a binding's scope or its other values.
 */
import { builtinCandidate } from "../../shared/contracts/method-candidates.js";
import { namedValue, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { literalFieldName } from "../objects/literal-field-name.js";

/** The name of the member that `value` reads: `[].slice`, `[]["slice"]`, and where a program asks for it before. */
export function methodRead(value: ts.Expression): string | undefined {
  const read = whereHeld(value);
  return ts.isPropertyAccessExpression(read) || ts.isElementAccessExpression(read) ? literalFieldName(read) : undefined;
}

/** What `value` is in an engine that has the built-in: `Array.isArray || own`, `test && Reflect.apply`, `test ? Map.groupBy : own`. */
function whereHeld(value: ts.Expression): ts.Expression {
  const inner = skipOuterExpressions(value);
  if (ts.isConditionalExpression(inner)) return whereHeld(inner.whenTrue);
  if (!ts.isBinaryExpression(inner)) return inner;
  switch (inner.operatorToken.kind) {
    case ts.SyntaxKind.AmpersandAmpersandToken:
      return whereHeld(inner.right);
    case ts.SyntaxKind.BarBarToken:
    case ts.SyntaxKind.QuestionQuestionToken:
      return whereHeld(inner.left);
    default:
      return inner;
  }
}

/** The variable that takes a method at `node`, by a pattern, a declaration or an assignment, and the method's name. */
export function methodTaken(node: ts.Node): readonly [variable: string, method: string] | undefined {
  if (ts.isBindingElement(node)) {
    const key = node.propertyName ?? node.name;
    return ts.isIdentifier(node.name) && ts.isIdentifier(key) ? [node.name.text, key.text] : undefined;
  }
  const [variable, value] = namedValue(node) ?? [];
  const method = value && methodRead(value);
  return variable && method !== undefined ? [variable.text, method] : undefined;
}

/** The method each variable name of a file takes, or `undefined` where it takes several. */
type MethodsByVariable = ReadonlyMap<string, string | undefined>;

const files = new WeakMap<ts.SourceFile, MethodsByVariable>();

function methodsByVariable(file: ts.SourceFile): MethodsByVariable {
  const known = files.get(file);
  if (known) return known;
  const methods = new Map<string, string | undefined>();
  const visit = (node: ts.Node): void => {
    const [variable, method] = methodTaken(node) ?? [];
    if (variable !== undefined)
      methods.set(variable, methods.has(variable) && methods.get(variable) !== method ? undefined : method);
    ts.forEachChild(node, visit);
  };
  visit(file);
  files.set(file, methods);
  return methods;
}

/**
 * (#10031) The hint of a call through a value that is probably a built-in method: `isArray(list)`, `has.call(object, key)`.
 * The call asks the callee itself which function it is, so a wrong guess only costs the question.
 */
export function borrowedMethodCandidate(callee: ts.Expression): string | undefined {
  if (callee.pos < 0) return undefined;
  const called = skipOuterExpressions(callee);
  const forwards = ts.isPropertyAccessExpression(called) && called.name.text === "call";
  const borrowed = forwards ? skipOuterExpressions(called.expression) : called;
  const method = ts.isIdentifier(borrowed)
    ? methodsByVariable(borrowed.getSourceFile()).get(borrowed.text)
    : forwards
      ? methodRead(borrowed)
      : undefined;
  return method === undefined ? undefined : builtinCandidate(method);
}
