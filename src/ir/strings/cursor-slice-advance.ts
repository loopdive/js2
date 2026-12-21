// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { stripParens } from "../../shared/binding-writes.js";

function field(raw: ts.Expression) {
  const expr = stripParens(raw);
  if (!ts.isPropertyAccessExpression(expr) || expr.questionDotToken || !ts.isIdentifier(expr.name)) return;
  return { owner: stripParens(expr.expression), key: expr.name.text };
}

function receiverField(expr: ts.Expression) {
  const property = field(expr);
  return property?.owner.kind === ts.SyntaxKind.ThisKeyword ? property.key : undefined;
}

function matchingSize(first: ts.Expression, second: ts.Expression) {
  return (
    (ts.isIdentifier(first) && ts.isIdentifier(second) && first.text === second.text) ||
    (ts.isNumericLiteral(first) && ts.isNumericLiteral(second) && Number(first.text) === Number(second.text))
  );
}

/** Only a private function-local slice result may join a fast committed write
 * to the exact original suffix. The suffix is deliberately not specialized. */
export function planCursorSliceAdvance(stmts: readonly ts.Statement[]) {
  const [declare, advance, finish] = stmts;
  if (
    stmts.length !== 3 ||
    !declare ||
    !ts.isVariableStatement(declare) ||
    declare.declarationList.flags & ts.NodeFlags.BlockScoped ||
    declare.declarationList.declarations.length !== 1 ||
    !advance ||
    !ts.isExpressionStatement(advance) ||
    !finish ||
    !ts.isReturnStatement(finish) ||
    !finish.expression
  )
    return;
  const body = declare.parent;
  if (!ts.isBlock(body) || body.statements.length !== 3) return;
  const fn = body.parent;
  if (
    !(ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) ||
    fn.body !== body ||
    fn.asteriskToken ||
    fn.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword) ||
    fn.parameters.some((p) => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)
  )
    return;
  const declaration = declare.declarationList.declarations[0]!;
  if (!ts.isIdentifier(declaration.name) || declaration.type || !declaration.initializer) return;
  const bindingName = declaration.name.text;
  if (fn.parameters.some(({ name }) => (name as ts.Identifier).text === bindingName)) return;
  const init = stripParens(declaration.initializer);
  if (!ts.isCallExpression(init) || init.questionDotToken || init.arguments.length !== 2) return;
  const method = field(init.expression);
  const input = method?.key === "slice" && receiverField(method.owner);
  const position = receiverField(init.arguments[0]!);
  const end = stripParens(init.arguments[1]!);
  if (
    !input ||
    !position ||
    input === position ||
    !ts.isBinaryExpression(end) ||
    end.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
    receiverField(end.left) !== position
  )
    return;
  const amount = stripParens(end.right);
  if (
    !ts.isNumericLiteral(amount) &&
    (!ts.isIdentifier(amount) || !fn.parameters.some(({ name }) => (name as ts.Identifier).text === amount.text))
  )
    return;
  const update = stripParens(advance.expression);
  if (
    !ts.isBinaryExpression(update) ||
    update.operatorToken.kind !== ts.SyntaxKind.PlusEqualsToken ||
    receiverField(update.left) !== position ||
    !matchingSize(amount, stripParens(update.right))
  )
    return;
  const result = stripParens(finish.expression);
  if (
    !ts.isCallExpression(result) ||
    result.questionDotToken ||
    result.arguments.length !== 2 ||
    !receiverField(result.expression)
  )
    return;
  const operand = stripParens(result.arguments[1]!);
  if (!ts.isIdentifier(operand) || operand.text !== declaration.name.text) return;
  return {
    name: bindingName,
    declaration,
    initializer: declaration.initializer,
    amount,
    input,
    position,
    advance,
    finish,
  };
}
