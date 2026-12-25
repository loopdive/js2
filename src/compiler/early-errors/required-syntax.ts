// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import type { EarlyErrorContext } from "./context.js";
import { isInsideAsyncFunction, LINE_TERMINATOR } from "./predicates.js";

export type RegisterCheck = (
  kinds: readonly ts.SyntaxKind[],
  check: (context: EarlyErrorContext, node: ts.Node) => void,
) => void;

/**
 * (#4621 D) A node the parser INVENTED to recover from missing source. TypeScript
 * marks these with a zero-width extent (`pos === end`); they carry no text and no
 * symbol. `EndOfFileToken` is the one legitimate zero-width node.
 */
function nodeIsParserSynthesizedMissing(node: ts.Node): boolean {
  return node.pos === node.end && node.kind !== ts.SyntaxKind.EndOfFileToken;
}

/** Grammar with required AST children, even when TS1109 itself is tolerated. */
export function registerRequiredSyntaxChecks(on: RegisterCheck): void {
  // (#4621 D) §14.12.1 — `switch ( Expression ) CaseBlock` and
  // `CaseClause : case Expression : StatementList`. Neither expression is
  // optional, so `switch () {}` and `case :` are SyntaxErrors.
  //
  // TypeScript DOES report both ("Expression expected.", code 1109) but that code
  // sits in `TOLERATED_SYNTAX_CODES` (compiler.ts) — #537 downgraded it to a
  // warning because the TS-mode parser raises it for several patterns that are
  // valid JavaScript. The blanket tolerance also swallowed these two genuine
  // grammar violations, so `language/statements/switch/S12.11_A3_T{1,4}` compiled,
  // RAN, and tripped their own `$DONOTEVALUATE()` sentinel instead of failing to
  // parse. Re-raise exactly the two recovered shapes here, on the same discipline
  // the 1121/1489/1487/1488 octal checks use for their own tolerated codes.
  //
  // This is a syntactic test on the RECOVERED AST, not a re-parse: the parser
  // leaves a zero-width invented Identifier in the missing expression's place, a
  // shape no well-formed source can produce.
  on([ts.SyntaxKind.SwitchStatement], (ctx, node) => {
    if (ts.isSwitchStatement(node) && nodeIsParserSynthesizedMissing(node.expression)) {
      ctx.addError(node, "Expression expected: a switch statement requires a discriminant");
    }
  });

  on([ts.SyntaxKind.CaseClause], (ctx, node) => {
    if (ts.isCaseClause(node) && nodeIsParserSynthesizedMissing(node.expression)) {
      ctx.addError(node, "Expression expected: a case clause requires a test expression");
    }
  });

  // (#9378) `var;` and `({ m() })`: the parser accepts both, and the checker, which a dynamic text never reaches, does not.
  // The head of `for (let = 1;;)`, where sloppy code reads a name, has an empty list too.
  on([ts.SyntaxKind.VariableStatement], (ctx, node) => {
    if ((node as ts.VariableStatement).declarationList.declarations.length === 0)
      ctx.addError(node, "A declaration needs a name");
  });

  on([ts.SyntaxKind.MethodDeclaration], (ctx, node) => {
    if (ts.isObjectLiteralExpression(node.parent) && !(node as ts.MethodDeclaration).body)
      ctx.addError(node, "A method of an object literal needs a body");
  });

  // (#9378) `({ async a: 0 })`: only a method has a modifier.
  on([ts.SyntaxKind.PropertyAssignment, ts.SyntaxKind.ShorthandPropertyAssignment], (ctx, node) => {
    if ((node as { modifiers?: ts.NodeArray<ts.Node> }).modifiers?.length)
      ctx.addError(node, "A property of an object literal has no modifier");
  });

  // (#9032) §12.10.1: a field needs its `;` where the next element is on its line. TypeScript's 1435 for it is tolerated.
  on([ts.SyntaxKind.ClassDeclaration, ts.SyntaxKind.ClassExpression], (ctx, node) => {
    const { members } = node as ts.ClassLikeDeclaration;
    const text = ctx.sourceFile.text;
    members.forEach((field, index) => {
      const next = members[index + 1];
      if (!next || !ts.isPropertyDeclaration(field) || text[field.end - 1] === ";") return;
      if (!LINE_TERMINATOR.test(text.slice(field.end, next.getStart(ctx.sourceFile))))
        ctx.addError(next, "A class field must end with a semicolon or a line break");
    });
  });

  // (#6864) Parentheses require an expression, even when TS1109 is tolerated.
  on([ts.SyntaxKind.ParenthesizedExpression], (ctx, node) => {
    if (ts.isParenthesizedExpression(node) && nodeIsParserSynthesizedMissing(node.expression)) {
      ctx.errors.push({
        message: "Expression expected: a parenthesized expression requires an expression",
        ...ctx.pos(node),
        severity: "error",
        file: ctx.sourceFile.fileName,
      });
    }
  });

  // The parser leaves a zero-width node where one of these statements needs a
  // condition, body, or separator. An omitted for head component uses undefined.
  on([ts.SyntaxKind.IfStatement], (ctx, node) => {
    if (
      ts.isIfStatement(node) &&
      (nodeIsParserSynthesizedMissing(node.expression) || nodeIsParserSynthesizedMissing(node.thenStatement))
    ) {
      ctx.addError(node, "Expression or statement expected in if statement");
    }
  });

  on([ts.SyntaxKind.ForStatement], (ctx, node) => {
    if (ts.isForStatement(node) && node.initializer && nodeIsParserSynthesizedMissing(node.initializer)) {
      ctx.addError(node.initializer, "Expression or semicolon expected in for statement");
    }
  });

  // (#8972) `await: 1` in a module parses as an `await` without its operand, followed by a label without its name.
  // In a script outside an async function, `await` is a name, which the parser does not always see.
  const { DeleteExpression, TypeOfExpression, VoidExpression, AwaitExpression } = ts.SyntaxKind;
  on([DeleteExpression, TypeOfExpression, VoidExpression, AwaitExpression], (ctx, node) => {
    if (node.kind === AwaitExpression && ctx.scriptGoal && !isInsideAsyncFunction(node)) return;
    const { expression } = node as ts.DeleteExpression | ts.TypeOfExpression | ts.VoidExpression | ts.AwaitExpression;
    if (nodeIsParserSynthesizedMissing(expression)) ctx.addError(node, "Expression expected after unary operator");
  });

  // §15.7: a FieldDefinition ends with a semicolon, which only a line terminator or the end of the class inserts (§12.10).
  on([ts.SyntaxKind.PropertyDeclaration], (ctx, node) => {
    if (!ts.isClassLike(node.parent)) return;
    const { text } = ctx.sourceFile;
    const next = node.parent.members[node.parent.members.indexOf(node as ts.PropertyDeclaration) + 1];
    if (
      next &&
      text[node.end - 1] !== ";" &&
      !/[\n\r\u2028\u2029]/.test(text.slice(node.end, next.getStart(ctx.sourceFile)))
    )
      ctx.addError(next, "';' or a line terminator expected after a class field");
  });

  // A line terminator prevents a postfix update. The next statement can start
  // with ++ or --, but its prefix operator still needs a real operand.
  on([ts.SyntaxKind.PrefixUnaryExpression], (ctx, node) => {
    if (
      ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) &&
      nodeIsParserSynthesizedMissing(node.operand)
    ) {
      ctx.addError(node, "Expression expected after prefix update operator");
    }
  });

  const binaryOnlyExpressionStarts = new Set([
    ts.SyntaxKind.AsteriskToken,
    ts.SyntaxKind.AmpersandToken,
    ts.SyntaxKind.InKeyword,
    ts.SyntaxKind.InstanceOfKeyword,
  ]);

  on([ts.SyntaxKind.PropertyAccessExpression], (ctx, node) => {
    if (nodeIsParserSynthesizedMissing((node as ts.PropertyAccessExpression).expression))
      ctx.addError(node, "Expression expected before a property access");
  });

  on([ts.SyntaxKind.BinaryExpression], (ctx, node) => {
    if (!ts.isBinaryExpression(node)) return;
    // `3 + yield 4` parses as `3 +` without its operand and a statement `yield 4`.
    if (nodeIsParserSynthesizedMissing(node.right)) ctx.addError(node, "Expression expected after binary operator");
    if (!nodeIsParserSynthesizedMissing(node.left)) return;
    const operator = node.operatorToken.kind;
    if (
      (ts.isExpressionStatement(node.parent) && binaryOnlyExpressionStarts.has(operator)) ||
      (ts.isThrowStatement(node.parent) && operator === ts.SyntaxKind.EqualsToken)
    ) {
      ctx.addError(node, "Expression expected before binary operator");
    }
  });
}
