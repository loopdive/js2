// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Which fields a constructor always gives its object.
import type ts from "typescript";
import { ts as api } from "../../../../src/ts-api.ts";

/**
 * The fields a constructor function stores before anything else can see the new object: its leading statements
 * up to the first that hands out `this` or can leave.
 */
export function fieldsFromTheStart(body: ts.Block): Set<string> {
  const fields = new Set<string>();
  const early = new Set<string>();
  const targets: string[] = [];
  /** False where `this` is handed out or the constructor can leave. */
  const scan = (node: ts.Node): boolean => {
    if (node.kind === api.SyntaxKind.SuperKeyword || api.isReturnStatement(node)) return false;
    if (api.isPropertyAccessExpression(node) && node.expression.kind === api.SyntaxKind.ThisKeyword) {
      if (api.isCallExpression(node.parent) && node.parent.expression === node) return false;
      if (!fields.has(node.name.text)) early.add(node.name.text);
      return true;
    }
    if (node.kind === api.SyntaxKind.ThisKeyword) return false;
    if (api.isFunctionLike(node) && !api.isArrowFunction(node)) return true;
    return api.forEachChild(node, (child) => !scan(child)) !== true;
  };
  for (const statement of body.statements) {
    let value: ts.Node = api.isExpressionStatement(statement) ? statement.expression : statement;
    targets.length = 0;
    while (api.isBinaryExpression(value) && value.operatorToken.kind === api.SyntaxKind.EqualsToken) {
      const { left } = value;
      if (api.isPropertyAccessExpression(left) && left.expression.kind === api.SyntaxKind.ThisKeyword)
        targets.push(left.name.text);
      else if (!scan(left)) return fields;
      value = value.right;
    }
    if (!scan(value)) return fields;
    for (const name of targets) if (!early.has(name)) fields.add(name);
  }
  return fields;
}
