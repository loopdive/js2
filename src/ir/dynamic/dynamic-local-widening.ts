// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { assignedIdentifier, updatedIdentifier } from "../../shared/binding-writes.js";
import { isConstantDeclarationList } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { bindingDeclarationList } from "../bindings/binding-pattern-plan.js";
import type { LocalDeclaration } from "./source-dynamic-locals.js";

/**
 * #3795 — prove the narrow mutable-local shape needed by Acorn's
 * `isPrivateNameConflicted`:
 *
 *   var next = "true";
 *   …
 *   next = (dynamicMember ? "s" : "i") + dynamicMember;
 *
 * The result is shared by selection and AST→IR lowering so widening cannot
 * claim and then demote. Candidates must be direct function-body mutable
 * declarations with a string-literal initializer; every write must be a plain
 * statement-position `=` whose RHS is a dynamic string concat. Compound,
 * update, assignment-as-value, nested-function, and wider mixed writes reject.
 */
export function collectDynamicStringLocalWidening(
  fn: ts.FunctionLikeDeclaration,
  initialDynamicNames: ReadonlySet<string>,
): ReadonlySet<string> {
  if (!fn.body || !ts.isBlock(fn.body) || initialDynamicNames.size === 0) return new Set();

  const candidates = new Map<string, ts.VariableDeclaration>();
  for (const statement of fn.body.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    if (isConstantDeclarationList(statement.declarationList)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.type === undefined &&
        declaration.initializer !== undefined &&
        ts.isStringLiteralLike(declaration.initializer)
      ) {
        candidates.set(declaration.name.text, declaration);
      }
    }
  }
  if (candidates.size === 0) return new Set();

  const writes = new Map<string, ts.Expression[]>();
  const invalid = new Set<string>();
  const assignmentOperators = new Set<ts.SyntaxKind>([
    ts.SyntaxKind.EqualsToken,
    ts.SyntaxKind.PlusEqualsToken,
    ts.SyntaxKind.MinusEqualsToken,
    ts.SyntaxKind.AsteriskEqualsToken,
    ts.SyntaxKind.SlashEqualsToken,
    ts.SyntaxKind.PercentEqualsToken,
    ts.SyntaxKind.AsteriskAsteriskEqualsToken,
    ts.SyntaxKind.LessThanLessThanEqualsToken,
    ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
    ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
    ts.SyntaxKind.AmpersandEqualsToken,
    ts.SyntaxKind.BarEqualsToken,
    ts.SyntaxKind.CaretEqualsToken,
    ts.SyntaxKind.QuestionQuestionEqualsToken,
    ts.SyntaxKind.AmpersandAmpersandEqualsToken,
    ts.SyntaxKind.BarBarEqualsToken,
  ]);

  const visit = (node: ts.Node, parent?: ts.Node): void => {
    if (node !== fn.body && ts.isFunctionLike(node)) return;
    const assigned = ts.isBinaryExpression(node) ? assignedIdentifier(node) : undefined;
    if (
      ts.isBinaryExpression(node) &&
      assigned &&
      assignmentOperators.has(node.operatorToken.kind) &&
      candidates.has(assigned.text)
    ) {
      const { text } = assigned;
      if (
        node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !parent ||
        !ts.isExpressionStatement(parent) ||
        parent.expression !== node
      ) {
        invalid.add(text);
      } else {
        const list = writes.get(text);
        if (list) list.push(node.right);
        else writes.set(text, [node.right]);
      }
    } else if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      const target = updatedIdentifier(node);
      if (target && candidates.has(target.text)) invalid.add(target.text);
    }
    ts.forEachChild(node, (child) => visit(child, node));
  };
  visit(fn.body);

  const unwrap = (expression: ts.Expression): ts.Expression => {
    let current = expression;
    while (ts.isParenthesizedExpression(current)) current = current.expression;
    return current;
  };

  const dynamicRooted = (expression: ts.Expression): boolean => {
    const candidate = unwrap(expression);
    if (ts.isIdentifier(candidate)) return initialDynamicNames.has(candidate.text);
    if (ts.isPropertyAccessExpression(candidate) || ts.isElementAccessExpression(candidate)) {
      return dynamicRooted(candidate.expression);
    }
    return false;
  };

  const concreteStringPiece = (expression: ts.Expression): boolean => {
    const candidate = unwrap(expression);
    if (ts.isStringLiteralLike(candidate)) return true;
    return (
      ts.isConditionalExpression(candidate) &&
      dynamicRooted(candidate.condition) &&
      concreteStringPiece(candidate.whenTrue) &&
      concreteStringPiece(candidate.whenFalse)
    );
  };

  const dynamicStringPiece = (expression: ts.Expression): boolean => {
    const candidate = unwrap(expression);
    if (dynamicRooted(candidate)) return true;
    if (!ts.isBinaryExpression(candidate) || candidate.operatorToken.kind !== ts.SyntaxKind.PlusToken) return false;
    const leftDynamic = dynamicStringPiece(candidate.left);
    const rightDynamic = dynamicStringPiece(candidate.right);
    return (
      (leftDynamic && (rightDynamic || concreteStringPiece(candidate.right))) ||
      (rightDynamic && concreteStringPiece(candidate.left))
    );
  };

  const widened = new Set<string>();
  for (const name of candidates.keys()) {
    const assignments = writes.get(name) ?? [];
    if (
      !invalid.has(name) &&
      assignments.length > 0 &&
      assignments.every((rhs) => {
        const candidate = unwrap(rhs);
        return (
          ts.isBinaryExpression(candidate) &&
          candidate.operatorToken.kind === ts.SyntaxKind.PlusToken &&
          dynamicStringPiece(candidate)
        );
      })
    ) {
      widened.add(name);
    }
  }
  return widened;
}

/** The resolver question that puts an unannotated local in the dynamic carrier. */
export interface CarrierLocalResolver {
  localNeedsDynamicCarrier?(declaration: LocalDeclaration): boolean;
}

/**
 * Whether a mutable (non-`const`) local lives in the dynamic carrier: a widened string local (above), or an
 * unannotated binding whose shared inference needs the carrier (`localNeedsDynamicCarrier`, Prepared). Binding storage,
 * the owned-append proof (#8051) and the i32-pure names (#8049) all ask this, so a carrier local is never a string
 * builder and never an i32 counter.
 */
export function widensLocalToDynamic(
  declaration: LocalDeclaration,
  resolver: CarrierLocalResolver | undefined,
  widenedStringLocals?: ReadonlySet<string>,
): boolean {
  const list = bindingDeclarationList(declaration);
  if (list && isConstantDeclarationList(list)) return false;
  return (
    (ts.isIdentifier(declaration.name) && widenedStringLocals?.has(declaration.name.text) === true) ||
    ((ts.isBindingElement(declaration) || !declaration.type) &&
      resolver?.localNeedsDynamicCarrier?.(declaration) === true)
  );
}
