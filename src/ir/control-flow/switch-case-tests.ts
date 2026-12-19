// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#2952 slices 4/6b, #7354 Ty) The `case` tests a lowered switch admits, decided once for the selector and
 * from-ast: every test is a numeric literal (the slice-4 dispatch table) or every test is a string literal (the
 * slice-6b string dispatch), with at most one `default`. The string dispatch compares only literal tests, so a
 * non-literal or mixed test must never reach it: it would be skipped, neither compared nor evaluated. The Prepared
 * path has no selector, so from-ast asks this too.
 */
import { ts } from "../../ts-api.js";
import { collectPatternBindingNames, collectReferencedIdentifiers } from "../analysis/ast-scope.js";

/** A plain NumericLiteral or a prefix-minus NumericLiteral; `null` for any other shape. */
export function numericCaseTestValue(expr: ts.Expression): number | null {
  if (ts.isNumericLiteral(expr)) return Number(expr.text.replace(/_/g, ""));
  if (
    ts.isPrefixUnaryExpression(expr) &&
    expr.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(expr.operand)
  )
    return -Number(expr.operand.text.replace(/_/g, ""));
  return null;
}

/** The text of a string-literal test; `null` for any other shape. */
export function stringCaseTestValue(expr: ts.Expression): string | null {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  return null;
}

export type SwitchCaseTests =
  | { readonly kind: "numeric" | "string" }
  | {
      readonly kind: "rejected";
      readonly reason: "switch-case-test-nonliteral" | "switch-multiple-defaults" | "switch-case-test-mixed";
      readonly node: ts.Node;
    };

export function switchCaseTests(stmt: ts.SwitchStatement): SwitchCaseTests {
  let defaults = 0;
  let numericTests = 0;
  let stringTests = 0;
  for (const clause of stmt.caseBlock.clauses) {
    if (ts.isCaseClause(clause)) {
      if (numericCaseTestValue(clause.expression) !== null) numericTests++;
      else if (stringCaseTestValue(clause.expression) !== null) stringTests++;
      else return { kind: "rejected", reason: "switch-case-test-nonliteral", node: clause.expression };
    } else if (++defaults > 1) return { kind: "rejected", reason: "switch-multiple-defaults", node: clause };
  }
  // §14.12.9 dispatch is strict equality, so a numeric test never matches a string disc (and vice versa); a mixed
  // set would need both mechanisms in one ladder.
  if (numericTests > 0 && stringTests > 0)
    return { kind: "rejected", reason: "switch-case-test-mixed", node: stmt.expression };
  return { kind: stringTests > 0 ? "string" : "numeric" };
}

/**
 * (#8137) The name of a lexical binding (`let`, `const`, `class`) of a clause that a later clause reads, or undefined.
 * The case block is one scope (§14.12), but a dispatch that enters the later clause skips the declaration, so the read
 * throws a ReferenceError there, which the lowered switch does not check. Names match as written, so a nested binding
 * of the same name counts too.
 */
export function crossClauseLexicalRead(stmt: ts.SwitchStatement): string | undefined {
  const declared = new Set<string>();
  for (const clause of stmt.caseBlock.clauses) {
    const read = new Set<string>();
    if (declared.size) for (const statement of clause.statements) collectReferencedIdentifiers(statement, read);
    const name = [...read].find((reference) => declared.has(reference));
    if (name !== undefined) return name;
    for (const statement of clause.statements) for (const lexical of lexicalNames(statement)) declared.add(lexical);
  }
  return undefined;
}

function lexicalNames(statement: ts.Statement): Iterable<string> {
  if (ts.isClassDeclaration(statement)) return statement.name ? [statement.name.text] : [];
  if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.BlockScoped)) return [];
  return statement.declarationList.declarations.flatMap((declaration) => [
    ...collectPatternBindingNames(declaration.name),
  ]);
}
