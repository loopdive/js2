// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";
import { isBindingSiteName } from "../../shared/binding-writes.js";

export interface TriviaLoopShape {
  readonly options: string;
  readonly locations: string;
  readonly callback: string;
  readonly line: ts.FunctionExpression;
  readonly block: ts.FunctionExpression;
}

interface SourceFunctions {
  readonly methods: ReadonlyMap<string, ts.FunctionExpression | undefined>;
  readonly predicates: ReadonlyMap<string, ts.FunctionDeclaration | undefined>;
  readonly writes: ReadonlySet<string>;
}

const label = (clause: ts.CaseOrDefaultClause | undefined): number | undefined =>
  clause && ts.isCaseClause(clause) && ts.isNumericLiteral(clause.expression)
    ? Number(clause.expression.text)
    : undefined;

function sameSyntax(actual: ts.Node, expected: ts.Node): boolean {
  if (ts.isParenthesizedExpression(actual)) return sameSyntax(actual.expression, expected);
  if (ts.isParenthesizedExpression(expected)) return sameSyntax(actual, expected.expression);
  if (actual.kind !== expected.kind) return false;
  if (
    ts.isPrefixUnaryExpression(actual) &&
    ts.isPrefixUnaryExpression(expected) &&
    actual.operator !== expected.operator
  )
    return false;
  if (
    ts.isPostfixUnaryExpression(actual) &&
    ts.isPostfixUnaryExpression(expected) &&
    actual.operator !== expected.operator
  )
    return false;
  if (ts.isIdentifier(actual) && ts.isIdentifier(expected)) return actual.text === expected.text;
  if (ts.isLiteralExpression(actual) && ts.isLiteralExpression(expected)) return actual.text === expected.text;
  if (
    ts.isVariableDeclarationList(actual) &&
    (actual.flags & ts.NodeFlags.BlockScoped) !== (expected.flags & ts.NodeFlags.BlockScoped)
  )
    return false;
  const children = (node: ts.Node) => {
    const list: ts.Node[] = [];
    ts.forEachChild(node, (child) => {
      list.push(child);
    });
    return list;
  };
  const a = children(actual),
    b = children(expected);
  return a.length === b.length && a.every((child, index) => sameSyntax(child, b[index]!));
}

function statementIs(actual: ts.Statement | undefined, expected: string): boolean {
  if (!actual) return false;
  const model = ts.createSourceFile("pattern.js", expected, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return model.statements.length === 1 && sameSyntax(actual, model.statements[0]!);
}

function localNames(statement: ts.Statement | undefined): string[] {
  if (!statement || !ts.isVariableStatement(statement) || statement.declarationList.flags & ts.NodeFlags.BlockScoped)
    return [];
  return statement.declarationList.declarations.map(({ name }) => (ts.isIdentifier(name) ? name.text : ""));
}

function thisOption(expression: ts.Expression | undefined) {
  if (!expression || !ts.isPropertyAccessExpression(expression) || expression.questionDotToken) return;
  const parent = expression.expression;
  if (
    ts.isPropertyAccessExpression(parent) &&
    !parent.questionDotToken &&
    parent.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isIdentifier(parent.name) &&
    ts.isIdentifier(expression.name)
  ) {
    return { options: parent.name.text, field: expression.name.text };
  }
}

function simpleMethod(clause: ts.CaseOrDefaultClause | undefined): string | undefined {
  const expression = clause?.statements[0];
  if (!expression || !ts.isExpressionStatement(expression) || !ts.isCallExpression(expression.expression)) return;
  const call = expression.expression.expression;
  if (ts.isPropertyAccessExpression(call) && ts.isIdentifier(call.name)) return call.name.text;
}

function callbackFlag(stmt: ts.Statement | undefined, options: string): string | undefined {
  if (!stmt || !ts.isIfStatement(stmt) || stmt.elseStatement) return;
  const access = thisOption(stmt.expression);
  if (access?.options === options) return access.field;
}

function safeLocationRead(stmt: ts.Statement | undefined, expression: string): boolean {
  const [name] = localNames(stmt);
  if (!name || !stmt || !ts.isVariableStatement(stmt) || stmt.declarationList.declarations.length !== 1) return false;
  const initializer = stmt.declarationList.declarations[0]!.initializer;
  if (
    !initializer ||
    !ts.isBinaryExpression(initializer) ||
    initializer.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken
  )
    return false;
  return statementIs(ts.factory.createExpressionStatement(initializer.left), expression + ";");
}

function lineComment(
  fn: ts.FunctionExpression,
  functions: SourceFunctions,
  position: string,
  input: string,
  options: string,
  callback: string,
): boolean {
  const [start, startLoc, read, loop, report] = fn.body.statements;
  const [origin] = localNames(start),
    [loc] = localNames(startLoc),
    [character] = localNames(read);
  const arg = fn.parameters[0]?.name;
  if (
    fn.body.statements.length !== 5 ||
    fn.parameters.length !== 1 ||
    !arg ||
    !ts.isIdentifier(arg) ||
    fn.parameters[0]!.dotDotDotToken ||
    fn.parameters[0]!.initializer ||
    !origin ||
    !loc ||
    !character ||
    new Set([origin, loc, character, arg.text]).size !== 4 ||
    !loop ||
    !ts.isWhileStatement(loop) ||
    !ts.isBinaryExpression(loop.expression)
  )
    return false;
  const predicate = loop.expression.right;
  if (
    !ts.isPrefixUnaryExpression(predicate) ||
    predicate.operator !== ts.SyntaxKind.ExclamationToken ||
    !ts.isCallExpression(predicate.operand) ||
    !ts.isIdentifier(predicate.operand.expression)
  )
    return false;
  const name = predicate.operand.expression.text;
  const bindsName = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === name && isBindingSiteName(node)) ||
    ts.forEachChild(node, bindsName) === true;
  if (bindsName(fn)) return false;
  const target = functions.predicates.get(name);
  const parameter = target?.parameters[0]?.name;
  if (
    functions.writes.has(name) ||
    [origin, loc, character, arg.text].includes(name) ||
    !target?.body ||
    target.body.statements.length !== 1 ||
    target.parameters.length !== 1 ||
    !parameter ||
    !ts.isIdentifier(parameter) ||
    target.parameters[0]!.initializer ||
    target.parameters[0]!.dotDotDotToken ||
    target.asteriskToken ||
    target.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword)
  )
    return false;
  const p = parameter.text;
  return (
    statementIs(target.body.statements[0], `return ${p} === 10 || ${p} === 13 || ${p} === 8232 || ${p} === 8233;`) &&
    statementIs(start, `var ${origin} = this.${position};`) &&
    safeLocationRead(startLoc, `this.${options}.${callback}`) &&
    statementIs(read, `var ${character} = this.${input}.charCodeAt(this.${position} += ${arg.text});`) &&
    statementIs(
      loop,
      `while (this.${position} < this.${input}.length && !${name}(${character})) {
      ${character} = this.${input}.charCodeAt(++this.${position});
    }`,
    ) &&
    callbackFlag(report, options) === callback
  );
}

function blockComment(
  fn: ts.FunctionExpression,
  position: string,
  input: string,
  options: string,
  locations: string,
  callback: string,
): boolean {
  const [startLoc, read, fail, advance, track, report] = fn.body.statements;
  const [loc] = localNames(startLoc),
    [start, end] = localNames(read);
  if (
    fn.body.statements.length !== 6 ||
    fn.parameters.length ||
    !loc ||
    !start ||
    !end ||
    new Set([loc, start, end]).size !== 3 ||
    !fail ||
    !ts.isIfStatement(fail) ||
    fail.elseStatement
  )
    return false;
  return (
    safeLocationRead(startLoc, `this.${options}.${callback}`) &&
    statementIs(
      read,
      `var ${start} = this.${position}, ${end} = this.${input}.indexOf("*/", this.${position} += 2);`,
    ) &&
    statementIs(ts.factory.createExpressionStatement(fail.expression), `${end} === -1;`) &&
    statementIs(advance, `this.${position} = ${end} + 2;`) &&
    callbackFlag(track, options) === locations &&
    callbackFlag(report, options) === callback
  );
}

/** The skipped regions are the branches whose effects are fully known with location tracking and callbacks off. */
export function proveTriviaShape(
  sw: ts.SwitchStatement,
  position: string,
  input: string,
  loopLabel: string,
  functions: SourceFunctions,
): TriviaLoopShape | undefined {
  const clauses = sw.caseBlock.clauses;
  if ([13, 10, 8232, 8233, 47].some((code) => clauses.filter((clause) => label(clause) === code).length !== 1)) return;
  const c = clauses.findIndex((clause) => label(clause) === 13);
  const [cr, lf, ls, ps] = clauses.slice(c, c + 4);
  if (
    !cr ||
    !lf ||
    !ls ||
    !ps ||
    label(lf) !== 10 ||
    label(ls) !== 8232 ||
    label(ps) !== 8233 ||
    cr.statements.length !== 1 ||
    lf.statements.length ||
    ls.statements.length ||
    ps.statements.length !== 3
  )
    return;
  if (
    !statementIs(
      cr.statements[0],
      `if (this.${input}.charCodeAt(this.${position} + 1) === 10) { ++this.${position}; }`,
    ) ||
    !statementIs(ps.statements[0], `++this.${position};`) ||
    !statementIs(ps.statements[2], "break;")
  )
    return;
  const tracking = ps.statements[1];
  if (!tracking || !ts.isIfStatement(tracking) || tracking.elseStatement) return;
  const location = thisOption(tracking.expression);
  const slash = clauses.find((clause) => label(clause) === 47);
  const dispatch = slash?.statements[0];
  if (
    !location ||
    !slash ||
    slash.statements.length !== 2 ||
    !dispatch ||
    !ts.isSwitchStatement(dispatch) ||
    !statementIs(slash.statements[1], "break;")
  )
    return;
  const [starCase, lineCase] = dispatch.caseBlock.clauses;
  const blockName = simpleMethod(starCase),
    lineName = simpleMethod(lineCase);
  if (
    !blockName ||
    !lineName ||
    !statementIs(
      dispatch,
      `switch (this.${input}.charCodeAt(this.${position} + 1)) {
    case 42: this.${blockName}(); break;
    case 47: this.${lineName}(2); break;
    default: break ${loopLabel};
  }`,
    )
  )
    return;
  const block = functions.methods.get(blockName),
    line = functions.methods.get(lineName);
  if (
    !block ||
    !line ||
    line.asteriskToken ||
    block.asteriskToken ||
    [line, block].some((fn) => fn.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword))
  )
    return;
  const callback = callbackFlag(line.body.statements[4], location.options);
  if (
    !callback ||
    !lineComment(line, functions, position, input, location.options, callback) ||
    !blockComment(block, position, input, location.options, location.field, callback)
  )
    return;
  return { options: location.options, locations: location.field, callback, line, block };
}
