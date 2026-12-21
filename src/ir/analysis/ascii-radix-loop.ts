// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { stripParens, hasDynamicScope } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

interface RadixLoop {
  readonly position: string;
  readonly input: string;
  readonly radix: string;
  readonly length: string;
  readonly total: string;
  readonly last: string;
  readonly gate?: string;
  readonly excluded: number;
}

const K = ts.SyntaxKind;
const numeric = (expression: ts.Expression | undefined, value: number): boolean =>
  !!expression && ts.isNumericLiteral(expression) && Number(expression.text) === value;
const id = (expression: ts.Expression | undefined): ts.Identifier | undefined => {
  if (!expression) return;
  const node = stripParens(expression);
  return ts.isIdentifier(node) ? node : undefined;
};
const binary = (expression: ts.Expression | undefined, operator: ts.SyntaxKind): ts.BinaryExpression | undefined => {
  if (!expression) return;
  const node = stripParens(expression);
  return ts.isBinaryExpression(node) && node.operatorToken.kind === operator ? node : undefined;
};

function variable(statement: ts.Statement | undefined, count: number) {
  return statement &&
    ts.isVariableStatement(statement) &&
    (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === 0 &&
    statement.declarationList.declarations.length === count
    ? statement.declarationList.declarations
    : undefined;
}

function single(statement: ts.Statement): ts.Statement | undefined {
  return ts.isBlock(statement) ? (statement.statements.length === 1 ? statement.statements[0] : undefined) : statement;
}

function assignment(statement: ts.Statement | undefined): ts.BinaryExpression | undefined {
  const inner = statement && single(statement);
  return inner && ts.isExpressionStatement(inner) ? binary(inner.expression, K.EqualsToken) : undefined;
}

function member(expression: ts.Expression): string | undefined {
  const access = stripParens(expression);
  return ts.isPropertyAccessExpression(access) &&
    !ts.isOptionalChain(access) &&
    access.expression.kind === K.ThisKeyword &&
    ts.isIdentifier(access.name)
    ? access.name.text
    : undefined;
}

function charRead(expression: ts.Expression | undefined) {
  if (!expression) return;
  const call = stripParens(expression);
  if (!ts.isCallExpression(call) || ts.isOptionalChain(call) || call.arguments.length !== 1) return;
  const access = stripParens(call.expression);
  if (
    !ts.isPropertyAccessExpression(access) ||
    ts.isOptionalChain(access) ||
    !ts.isIdentifier(access.name) ||
    access.name.text !== "charCodeAt"
  )
    return;
  const input = member(access.expression);
  const position = member(call.arguments[0]!);
  if (input && position && input !== position) return { input, position };
}

function increment(expression: ts.Expression): ts.Expression | undefined {
  const node = stripParens(expression);
  if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && node.operator === K.PlusPlusToken)
    return node.operand;
}

function closedAsciiDigitMap(
  statement: ts.Statement,
  isCode: (expression: ts.Expression) => boolean,
  isDigit: (expression: ts.Expression) => boolean,
  isInfinity: (expression: ts.Expression) => boolean,
): boolean {
  let current = statement;
  for (const [base, bias] of [
    [97, 10],
    [65, 10],
    [48, 0],
  ] as const) {
    if (!ts.isIfStatement(current) || !current.elseStatement) return false;
    const condition = bias ? current.expression : binary(current.expression, K.AmpersandAmpersandToken)?.left;
    const lower = binary(condition, K.GreaterThanEqualsToken);
    if (!lower || !isCode(lower.left) || !numeric(lower.right, base)) return false;
    if (!bias) {
      const upper = binary(binary(current.expression, K.AmpersandAmpersandToken)?.right, K.LessThanEqualsToken);
      if (!upper || !isCode(upper.left) || !numeric(upper.right, 57)) return false;
    }
    const write = assignment(current.thenStatement);
    if (!write || !isDigit(write.left)) return false;
    const plus = bias ? binary(write.right, K.PlusToken) : undefined;
    if (bias && (!plus || !numeric(plus.right, bias))) return false;
    const minus = binary(bias ? plus!.left : write.right, K.MinusToken);
    if (!minus || !isCode(minus.left) || !numeric(minus.right, base)) return false;
    current = current.elseStatement;
  }
  const invalid = assignment(current);
  return !!invalid && isDigit(invalid.left) && isInfinity(invalid.right);
}

function excludedArm(statement: ts.Statement | undefined, isCode: (expression: ts.Expression) => boolean) {
  if (!statement || !ts.isIfStatement(statement) || statement.elseStatement) return;
  const cond = binary(statement.expression, K.AmpersandAmpersandToken);
  const gate = id(cond?.left);
  const test = binary(cond?.right, K.EqualsEqualsEqualsToken);
  if (!gate || !test || !isCode(test.left) || !ts.isNumericLiteral(test.right)) return;
  const excluded = Number(test.right.text);
  if (Number.isInteger(excluded) && excluded >= 0 && excluded <= 127) return { gate, excluded };
}

/** Recognize an ASCII digit reduction with a single cursor update and no effects on admitted characters. */
export function planAsciiRadixLoop(loop: ts.ForStatement, checker: ts.TypeChecker): RadixLoop | undefined {
  const block = loop.parent;
  if (!ts.isBlock(block) || !ts.isFunctionExpression(block.parent) || hasDynamicScope(block)) return;
  const { initializer, incrementor, statement } = loop;
  if (
    !initializer ||
    !ts.isVariableDeclarationList(initializer) ||
    initializer.declarations.length !== 2 ||
    (initializer.flags & ts.NodeFlags.BlockScoped) !== 0 ||
    !ts.isBlock(statement)
  )
    return;
  const [counter, bound] = initializer.declarations;
  if (
    !counter ||
    !bound ||
    !ts.isIdentifier(counter.name) ||
    !ts.isIdentifier(bound.name) ||
    !numeric(counter.initializer, 0) ||
    !bound.initializer
  )
    return;
  const symbolOf = (expression: ts.Expression | undefined) => {
    const node = id(expression);
    return node && checker.getSymbolAtLocation(node);
  };
  const matches = (expression: ts.Expression | undefined, expected: ts.Expression): boolean => {
    const symbol = symbolOf(expected);
    return !!symbol && symbolOf(expression) === symbol;
  };
  const limitTest = binary(loop.condition, K.LessThanToken);
  const update = binary(incrementor, K.CommaToken);
  const counterUpdate = update && increment(update.left);
  const cursorUpdate = update && increment(update.right);
  const position = cursorUpdate && member(cursorUpdate);
  if (
    !limitTest ||
    !matches(limitTest.left, counter.name) ||
    !matches(limitTest.right, bound.name) ||
    !matches(counterUpdate, counter.name) ||
    !position
  )
    return;

  const [read, ...body] = statement.statements;
  if ((body.length !== 4 && body.length !== 5) || !read) return;
  const declarations = variable(read, 2);
  const code = declarations?.[0];
  const digit = declarations?.[1];
  const initialDigit = digit?.initializer && stripParens(digit.initializer);
  if (
    !code ||
    !digit ||
    !ts.isIdentifier(code.name) ||
    !ts.isIdentifier(digit.name) ||
    (initialDigit && (!ts.isVoidExpression(initialDigit) || !numeric(initialDigit.expression, 0)))
  )
    return;
  const fields = charRead(code.initializer);
  if (!fields || fields.position !== position) return;
  const isCode = (expression: ts.Expression) => matches(expression, code.name as ts.Identifier);
  const isDigit = (expression: ts.Expression) => matches(expression, digit.name as ts.Identifier);
  const isInfinity = (expression: ts.Expression): boolean => {
    const name = id(expression);
    return name?.text === "Infinity" && !!symbolOf(name)?.declarations?.some((d) => d.getSourceFile().hasNoDefaultLib);
  };
  const boundValue = stripParens(bound.initializer);
  if (!ts.isConditionalExpression(boundValue) || !isInfinity(boundValue.whenTrue)) return;
  const limited = id(boundValue.whenFalse);
  const lengthCheck = binary(boundValue.condition, K.EqualsEqualsToken);
  if (!limited || !lengthCheck || !matches(lengthCheck.left, limited) || lengthCheck.right.kind !== K.NullKeyword)
    return;
  const excluded = body.length === 5 ? excludedArm(body.shift(), isCode) : undefined;
  if (body.length !== 4 || (statement.statements.length === 6 && !excluded)) return;
  const [classifier, stop, remember, fold] = body;
  if (
    !classifier ||
    !closedAsciiDigitMap(classifier, isCode, isDigit, isInfinity) ||
    !stop ||
    !ts.isIfStatement(stop) ||
    stop.elseStatement
  )
    return;
  const breakStatement = single(stop.thenStatement);
  const threshold = binary(stop.expression, K.GreaterThanEqualsToken);
  const radix = id(threshold?.right);
  if (
    !breakStatement ||
    !ts.isBreakStatement(breakStatement) ||
    breakStatement.label ||
    !threshold ||
    !isDigit(threshold.left) ||
    !radix
  )
    return;
  const last = assignment(remember);
  const total = assignment(fold);
  const sum = binary(total?.right, K.PlusToken);
  const product = binary(sum?.left, K.AsteriskToken);
  const totalName = id(total?.left);
  const lastName = id(last?.left);
  if (
    !last ||
    !lastName ||
    !isCode(last.right) ||
    !totalName ||
    !sum ||
    !isDigit(sum.right) ||
    !product ||
    !matches(product.left, totalName) ||
    !matches(product.right, radix)
  )
    return;
  const locals = [
    counter.name,
    bound.name,
    code.name,
    digit.name,
    radix,
    limited,
    totalName,
    lastName,
    ...(excluded ? [excluded.gate] : []),
  ];
  const identities = locals.map(symbolOf);
  if (identities.includes(undefined) || new Set(identities).size !== locals.length) return;
  // In sloppy functions, a body var may alias an arguments element via a
  // parameter of the same name. The skipped intermediate writes must not
  // escape through the arguments object or its mapped parameter cells.
  if (
    [counter.name, bound.name, code.name, digit.name, totalName, lastName].some((name) =>
      symbolOf(name)?.declarations?.some(ts.isParameter),
    )
  )
    return;
  const index = block.statements.indexOf(loop);
  const previous = block.statements[index - 1];
  if (
    !previous ||
    !ts.isVariableStatement(previous) ||
    (previous.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0
  )
    return;
  const initializers = previous.declarationList.declarations;
  const initial = initializers.findIndex((decl) => ts.isIdentifier(decl.name) && matches(decl.name, totalName));
  if (
    initial < 0 ||
    !initializers.some((decl) => ts.isIdentifier(decl.name) && matches(decl.name, lastName)) ||
    !numeric(initializers[initial]!.initializer, 0) ||
    initializers.slice(initial + 1).some((decl) => !ts.isIdentifier(decl.name) || !numeric(decl.initializer, 0))
  )
    return;
  if (excluded) {
    const declaration = symbolOf(excluded.gate)?.valueDeclaration;
    if (
      !declaration ||
      !ts.isVariableDeclaration(declaration) ||
      declaration.getEnd() > loop.getStart() ||
      !ts.isVariableDeclarationList(declaration.parent) ||
      (declaration.parent.flags & ts.NodeFlags.BlockScoped) !== 0 ||
      !ts.isVariableStatement(declaration.parent.parent) ||
      declaration.parent.parent.parent !== block
    )
      return;
  }
  const dead = new Set(identities.slice(0, 4));
  const outsideUse = (node: ts.Node): boolean =>
    node !== loop &&
    ((ts.isIdentifier(node) && dead.has(symbolOf(node))) || ts.forEachChild(node, outsideUse) === true);
  if (outsideUse(block)) return;
  return {
    ...fields,
    radix: radix.text,
    length: limited.text,
    total: totalName.text,
    last: lastName.text,
    gate: excluded?.gate.text,
    excluded: excluded?.excluded ?? -1,
  };
}
