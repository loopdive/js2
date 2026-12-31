// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isLogicalAssignmentTarget } from "../../shared/binding-writes.js";
import { isProvidedGlobalName } from "../../shared/always-undefined-binding.js";
import { ts } from "../../ts-api.js";
import { collectFunctionOwnLocals } from "../analysis/ast-scope.js";
import { isAssignmentOperatorKind } from "../bindings/assignment-statement-shape.js";
import { isSimpleParameterList, isStrictContext } from "../../shared/is-strict-function.js";
import { isFunctionScopeBoundary } from "../../shared/var-scopes.js";
import { isPrivateName } from "./written-names.js";

export interface LocalEvalVar {
  readonly name: string;
  readonly initial?: number;
}

/** Sloppy direct eval creates a new deletable var in the calling activation.
 * Model it as a fresh cell only if every subsequent use is dominated by
 * the call and no closure, deletion or other dynamic scope can observe it. */
export function localEvalVar(call: ts.CallExpression, script: ts.SourceFile): LocalEvalVar | undefined {
  const [stmt] = script.statements;
  if (
    script.statements.length !== 1 ||
    !stmt ||
    !ts.isVariableStatement(stmt) ||
    stmt.modifiers?.length ||
    stmt.declarationList.flags & ts.NodeFlags.BlockScoped ||
    stmt.declarationList.declarations.hasTrailingComma ||
    stmt.declarationList.declarations.length !== 1
  )
    return;
  const decl = stmt.declarationList.declarations[0]!;
  if (!ts.isIdentifier(decl.name) || decl.type || decl.exclamationToken || decl.name.getText(script) !== decl.name.text)
    return;
  const name = decl.name.text;
  if (
    isProvidedGlobalName(name) ||
    ["eval", "arguments", "enum", "let", "yield", "await"].includes(name) ||
    isPrivateName(name)
  )
    return;
  const init = decl.initializer;
  if (init && (!ts.isNumericLiteral(init) || /^0[0-9_]/.test(init.getText(script)))) return;
  let expr: ts.Expression = call;
  while (
    ts.isParenthesizedExpression(expr.parent) ||
    (ts.isBinaryExpression(expr.parent) && expr.parent.operatorToken.kind === ts.SyntaxKind.CommaToken)
  )
    expr = expr.parent;
  const parent = expr.parent;
  if (
    ts.isBinaryExpression(parent) &&
    parent.right === expr &&
    ts.isIdentifier(parent.left) &&
    isAssignmentOperatorKind(parent.operatorToken.kind) &&
    !isLogicalAssignmentTarget(parent.left)
  )
    expr = parent;
  if (!ts.isExpressionStatement(expr.parent) || !ts.isBlock(expr.parent.parent)) return;
  const body = expr.parent.parent;
  const fn = body.parent;
  if (
    !(ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn)) ||
    fn.asteriskToken ||
    fn.modifiers?.length ||
    !isSimpleParameterList(fn.parameters) ||
    fn.name?.text === name ||
    ts.findAncestor(call, (n) => isFunctionScopeBoundary(n) && isStrictContext(n)) ||
    ts.isExternalModule(call.getSourceFile())
  )
    return;
  const locals = new Set<string>();
  collectFunctionOwnLocals(fn, locals);
  if (locals.has(name)) return;
  const unsafe = (node: ts.Node): true | undefined => {
    if (
      isFunctionScopeBoundary(node) ||
      ts.isClassLike(node) ||
      ts.isWithStatement(node) ||
      ts.isDeleteExpression(node) ||
      ts.isVariableDeclarationList(node) ||
      (ts.isIdentifier(node) && node.text === "eval" && node !== call.expression)
    )
      return true;
    return ts.forEachChild(node, unsafe);
  };
  if (unsafe(body)) return;
  return init ? { name, initial: Number(init.text) } : { name };
}
