// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The writes that can change what is known about the encoding of a variable's text, found in the source alone. */
import { assignedIdentifier, updatedIdentifier } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import type { InPlaceResolver } from "../functions/in-place-callback.js";

interface PotentialStringEncodingWrite {
  readonly name: string;
  readonly rhs?: ts.Expression;
  readonly append: boolean;
}

/** Collect possible writes in evaluation order, excluding nested functions but (#8537) for those lowered in place. */
export function collectPotentialStringEncodingWrites(
  root: ts.Node,
  resolver: InPlaceResolver | undefined,
): readonly PotentialStringEncodingWrite[] {
  const writes: PotentialStringEncodingWrite[] = [];

  const visit = (node: ts.Node): void => {
    const isDeferred = ts.isFunctionLike(node) && resolver?.numberVectors?.isInPlace(node) !== true;
    if (node !== root && (isDeferred || ts.isClassStaticBlockDeclaration(node))) return;

    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      // Assignment-expression side effects in the RHS happen before the outer
      // identifier write, so record them first for the abstract transfer.
      visit(node.right);
      const target = assignedIdentifier(node);
      if (target) {
        const op = node.operatorToken.kind;
        writes.push({
          name: target.text,
          ...(op === ts.SyntaxKind.EqualsToken || op === ts.SyntaxKind.PlusEqualsToken ? { rhs: node.right } : {}),
          append: op === ts.SyntaxKind.PlusEqualsToken,
        });
      } else {
        visit(node.left);
      }
      return;
    }

    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      visit(node.initializer);
      writes.push({ name: node.name.text, rhs: node.initializer, append: false });
      return;
    }

    const updated =
      ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node) ? updatedIdentifier(node) : undefined;
    if (updated) {
      writes.push({ name: updated.text, append: false });
      return;
    }

    // `for (outerBinding of iterable)` performs a write on every iteration.
    // The element encoding is not represented by this syntax-level summary,
    // so kill any matching outer string fact conservatively.
    if (ts.isForOfStatement(node) && ts.isIdentifier(node.initializer)) {
      visit(node.expression);
      writes.push({ name: node.initializer.text, append: false });
      visit(node.statement);
      return;
    }

    ts.forEachChild(node, visit);
  };

  visit(root);
  return writes;
}
