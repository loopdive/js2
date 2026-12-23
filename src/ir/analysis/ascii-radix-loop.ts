// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { stripParens, hasDynamicScope } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { binary, propertyRead, thisRead } from "./property-patterns.js";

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
const thisMember = (expression: ts.Expression | undefined) => thisRead(expression, "read");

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

function charRead(expression: ts.Expression | undefined) {
  if (!expression) return;
  const call = stripParens(expression);
  if (!ts.isCallExpression(call) || ts.isOptionalChain(call) || call.arguments.length !== 1) return;
  const method = propertyRead(call.expression, "read");
  if (method?.key !== "charCodeAt") return;
  const input = thisMember(method.owner);
  const position = thisMember(call.arguments[0]);
  if (input && position && input !== position) return { input, position };
}

function increment(expression: ts.Expression): ts.Expression | undefined {
  const node = stripParens(expression);
  if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && node.operator === K.PlusPlusToken)
    return node.operand;
}

/** Tells the names of one loop apart by their symbols. */
function identities(checker: ts.TypeChecker) {
  const symbolOf = (expression: ts.Expression | undefined) => {
    const node = id(expression);
    return node && checker.getSymbolAtLocation(node);
  };
  const matches = (expression: ts.Expression | undefined, expected: ts.Expression): boolean => {
    const symbol = symbolOf(expected);
    return !!symbol && symbolOf(expression) === symbol;
  };
  const isInfinity = (expression: ts.Expression): boolean => {
    const name = id(expression);
    return name?.text === "Infinity" && !!symbolOf(name)?.declarations?.some((d) => d.getSourceFile().hasNoDefaultLib);
  };
  return { symbolOf, matches, isInfinity };
}
type Identities = ReturnType<typeof identities>;

/** Recognizes the values the loop body computes with. */
interface Terms {
  readonly isCode: (expression: ts.Expression) => boolean;
  readonly isDigit: (expression: ts.Expression) => boolean;
  readonly isInfinity: (expression: ts.Expression) => boolean;
}

function closedAsciiDigitMap(statement: ts.Statement, { isCode, isDigit, isInfinity }: Terms): boolean {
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

function excludedArm(statement: ts.Statement | undefined, { isCode }: Terms) {
  if (!statement || !ts.isIfStatement(statement) || statement.elseStatement) return;
  const cond = binary(statement.expression, K.AmpersandAmpersandToken);
  const gate = id(cond?.left);
  const test = binary(cond?.right, K.EqualsEqualsEqualsToken);
  if (!gate || !test || !isCode(test.left) || !ts.isNumericLiteral(test.right)) return;
  const excluded = Number(test.right.text);
  if (Number.isInteger(excluded) && excluded >= 0 && excluded <= 127) return { gate, excluded };
}

/** `<length> == null ? Infinity : <length>` */
function boundedLength(bound: ts.Expression, { matches, isInfinity }: Identities): ts.Identifier | undefined {
  const value = stripParens(bound);
  if (!ts.isConditionalExpression(value) || !isInfinity(value.whenTrue)) return;
  const length = id(value.whenFalse);
  const check = binary(value.condition, K.EqualsEqualsToken);
  if (length && check && matches(check.left, length) && check.right.kind === K.NullKeyword) return length;
}

/** `for (var counter = 0, bound = <length or Infinity>; counter < bound; ++counter, ++this.position)` */
function loopHead({ initializer, condition, incrementor }: ts.ForStatement, names: Identities) {
  if (
    !initializer ||
    !ts.isVariableDeclarationList(initializer) ||
    initializer.declarations.length !== 2 ||
    (initializer.flags & ts.NodeFlags.BlockScoped) !== 0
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
  const limit = binary(condition, K.LessThanToken);
  const update = binary(incrementor, K.CommaToken);
  const position = update && thisMember(increment(update.right));
  const length = boundedLength(bound.initializer, names);
  if (
    limit &&
    names.matches(limit.left, counter.name) &&
    names.matches(limit.right, bound.name) &&
    update &&
    names.matches(increment(update.left), counter.name) &&
    position &&
    length
  )
    return { counter: counter.name, bound: bound.name, position, length };
}

/** `var code = this.input.charCodeAt(this.position), digit = void 0;` */
function characterRead(statement: ts.Statement | undefined) {
  const [code, digit] = variable(statement, 2) ?? [];
  const initial = digit?.initializer && stripParens(digit.initializer);
  if (
    !code ||
    !digit ||
    !ts.isIdentifier(code.name) ||
    !ts.isIdentifier(digit.name) ||
    (initial && (!ts.isVoidExpression(initial) || !numeric(initial.expression, 0)))
  )
    return;
  const fields = charRead(code.initializer);
  if (fields) return { fields, code: code.name, digit: digit.name };
}

/** `if (digit >= radix) break;` */
function radixStop(statement: ts.Statement | undefined, { isDigit }: Terms): ts.Identifier | undefined {
  if (!statement || !ts.isIfStatement(statement) || statement.elseStatement) return;
  const exit = single(statement.thenStatement);
  const threshold = binary(statement.expression, K.GreaterThanEqualsToken);
  if (exit && ts.isBreakStatement(exit) && !exit.label && threshold && isDigit(threshold.left))
    return id(threshold.right);
}

/** `last = code; total = total * radix + digit;` */
function digitFold(
  [remember, fold]: readonly ts.Statement[],
  radix: ts.Identifier,
  { matches }: Identities,
  { isCode, isDigit }: Terms,
) {
  const write = assignment(remember);
  const last = id(write?.left);
  const update = assignment(fold);
  const total = id(update?.left);
  const sum = binary(update?.right, K.PlusToken);
  const product = binary(sum?.left, K.AsteriskToken);
  if (
    write &&
    last &&
    isCode(write.right) &&
    total &&
    sum &&
    isDigit(sum.right) &&
    product &&
    matches(product.left, total) &&
    matches(product.right, radix)
  )
    return { last, total };
}

/** What follows the character read: an optional excluded character, the digit map, the stop and the fold. */
function digitSteps(statements: readonly ts.Statement[], names: Identities, terms: Terms) {
  const excluded = statements.length === 5 ? excludedArm(statements[0], terms) : undefined;
  if (statements.length !== (excluded ? 5 : 4)) return;
  const [classifier, stop, ...fold] = statements.slice(-4);
  if (!classifier || !closedAsciiDigitMap(classifier, terms)) return;
  const radix = radixStop(stop, terms);
  const folded = radix && digitFold(fold, radix, names, terms);
  if (folded) return { ...folded, radix, excluded };
}

/** Every name is its own binding, and no write of the loop can be seen through the function's arguments. */
function separateBindings(
  written: readonly ts.Identifier[],
  read: readonly ts.Identifier[],
  { symbolOf }: Identities,
): boolean {
  const symbols = [...written, ...read].map(symbolOf);
  if (symbols.includes(undefined) || new Set(symbols).size !== symbols.length) return false;
  // In sloppy functions, a body var may alias an arguments element via a
  // parameter of the same name. The skipped intermediate writes must not
  // escape through the arguments object or its mapped parameter cells.
  return !written.some((name) => symbolOf(name)?.declarations?.some(ts.isParameter));
}

/** The statement before the loop declares `last` and sets `total`, with every variable after it, to 0. */
function startsAtZero(
  previous: ts.Statement | undefined,
  total: ts.Identifier,
  last: ts.Identifier,
  { matches }: Identities,
): boolean {
  if (
    !previous ||
    !ts.isVariableStatement(previous) ||
    (previous.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0
  )
    return false;
  const { declarations } = previous.declarationList;
  const declares = (name: ts.Identifier) => (decl: ts.VariableDeclaration) =>
    ts.isIdentifier(decl.name) && matches(decl.name, name);
  const initial = declarations.findIndex(declares(total));
  return (
    initial >= 0 &&
    declarations.some(declares(last)) &&
    declarations.slice(initial).every((decl) => ts.isIdentifier(decl.name) && numeric(decl.initializer, 0))
  );
}

/** The gate is a `var` that a statement of `block` declares before the loop. */
function declaredBefore(gate: ts.Identifier, loop: ts.ForStatement, block: ts.Block, { symbolOf }: Identities) {
  const declaration = symbolOf(gate)?.valueDeclaration;
  return (
    !!declaration &&
    ts.isVariableDeclaration(declaration) &&
    declaration.getEnd() <= loop.getStart() &&
    ts.isVariableDeclarationList(declaration.parent) &&
    (declaration.parent.flags & ts.NodeFlags.BlockScoped) === 0 &&
    ts.isVariableStatement(declaration.parent.parent) &&
    declaration.parent.parent.parent === block
  );
}

function usedOutside(
  names: readonly ts.Identifier[],
  loop: ts.ForStatement,
  block: ts.Block,
  { symbolOf }: Identities,
): boolean {
  const symbols = new Set(names.map(symbolOf));
  const uses = (node: ts.Node): boolean =>
    node !== loop && ((ts.isIdentifier(node) && symbols.has(symbolOf(node))) || ts.forEachChild(node, uses) === true);
  return uses(block);
}

/** Recognize an ASCII digit reduction with a single cursor update and no effects on admitted characters. */
export function planAsciiRadixLoop(loop: ts.ForStatement, checker: ts.TypeChecker): RadixLoop | undefined {
  const { parent: block, statement } = loop;
  if (!ts.isBlock(block) || !ts.isFunctionExpression(block.parent) || hasDynamicScope(block) || !ts.isBlock(statement))
    return;
  const names = identities(checker);
  const head = loopHead(loop, names);
  const [first, ...body] = statement.statements;
  const read = characterRead(first);
  if (!head || !read || read.fields.position !== head.position) return;
  const { fields, code, digit } = read;
  const steps = digitSteps(body, names, {
    isCode: (expression) => names.matches(expression, code),
    isDigit: (expression) => names.matches(expression, digit),
    isInfinity: names.isInfinity,
  });
  if (!steps) return;
  const { radix, total, last, excluded } = steps;
  const loopLocals = [head.counter, head.bound, code, digit];
  if (
    !separateBindings(
      [...loopLocals, total, last],
      [radix, head.length, ...(excluded ? [excluded.gate] : [])],
      names,
    ) ||
    !startsAtZero(block.statements[block.statements.indexOf(loop) - 1], total, last, names) ||
    (excluded && !declaredBefore(excluded.gate, loop, block, names)) ||
    usedOutside(loopLocals, loop, block, names)
  )
    return;
  return {
    ...fields,
    radix: radix.text,
    length: head.length.text,
    total: total.text,
    last: last.text,
    gate: excluded?.gate.text,
    excluded: excluded?.excluded ?? -1,
  };
}
