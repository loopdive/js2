// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import type { EarlyErrorContext } from "./context.js";
import { isInsideAsyncFunction, LINE_TERMINATOR } from "./predicates.js";

export type RegisterCheck = (
  kinds: readonly ts.SyntaxKind[],
  check: (context: EarlyErrorContext, node: ts.Node) => void,
) => void;

/**
 * A name the parser INVENTED because the source has nothing where the grammar requires an expression or a name.
 * It has no width, a shape that no well-formed source produces.
 */
function isInventedName(node: ts.Node): boolean {
  return node.pos === node.end;
}

/**
 * In a script outside an async function `await` is a name, which the parser does not always see:
 * it reads `await;` as the operator without an operand.
 */
function isAwaitUsedAsName(ctx: EarlyErrorContext, { parent }: ts.Node): boolean {
  return ctx.scriptGoal && ts.isAwaitExpression(parent) && !isInsideAsyncFunction(parent);
}

/** Grammar with required parts. TypeScript reports them with codes that are tolerated for the sake of other sources. */
export function registerRequiredSyntaxChecks(on: RegisterCheck): void {
  // (#9004) One rule for `let x = ;`, `while () {}`, `switch () {}`, `1 + ;`, `throw` before a line break and the rest
  // of TypeScript's 1109, which `TOLERATED_SYNTAX_CODES` turns into a warning.
  on([ts.SyntaxKind.Identifier], (ctx, node) => {
    if (isInventedName(node) && !isAwaitUsedAsName(ctx, node)) ctx.addError(node, "Expression expected");
  });

  // (#9378) `({ m() })` and `({ async a: 0 })`: the parser accepts both, and the checker, which a dynamic text never
  // reaches, does not.
  on([ts.SyntaxKind.MethodDeclaration], (ctx, node) => {
    if (ts.isObjectLiteralExpression(node.parent) && !(node as ts.MethodDeclaration).body)
      ctx.addError(node, "A method of an object literal needs a body");
  });

  on([ts.SyntaxKind.PropertyAssignment, ts.SyntaxKind.ShorthandPropertyAssignment], (ctx, node) => {
    if ((node as { modifiers?: ts.NodeArray<ts.Node> }).modifiers?.length)
      ctx.addError(node, "A property of an object literal has no modifier");
  });

  // (#9032) §15.7, §12.10.1: a field needs its `;` where the next element is on its line. TypeScript's 1435 for it is tolerated.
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
}
