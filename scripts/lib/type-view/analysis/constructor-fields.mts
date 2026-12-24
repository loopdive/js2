// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Which fields a constructor always gives its object.
import type ts from "typescript";
import { ts as api } from "../../../../src/ts-api.ts";

/** What runs on a new object, in order, for a class without a parent or a constructor function. */
export interface Start {
  readonly fields?: readonly ts.PropertyDeclaration[];
  readonly parameters?: readonly ts.ParameterDeclaration[];
  readonly body?: ts.Block;
}

/**
 * The fields that are stored before anything else can see the new object: those of the class and of the leading
 * statements, up to the first code that hands out `this` or can leave.
 */
export function fieldsFromTheStart({ fields = [], parameters = [], body }: Start): Set<string> {
  const stored = new Set<string>();
  /** Fields that the code reads before it has stored them. */
  const early = new Set<string>();
  const store = (name: string): void => {
    if (!early.has(name)) stored.add(name);
  };
  /** False where `this` is handed out or the constructor can leave. */
  const scan = (node: ts.Node): boolean => {
    if (node.kind === api.SyntaxKind.SuperKeyword || api.isReturnStatement(node)) return false;
    if (isFieldOfThis(node)) {
      if (api.isCallExpression(node.parent) && node.parent.expression === node) return false;
      if (!stored.has(node.name.text)) early.add(node.name.text);
      return true;
    }
    if (node.kind === api.SyntaxKind.ThisKeyword) return false;
    if (api.isFunctionLike(node) && !api.isArrowFunction(node)) return true;
    return api.forEachChild(node, (child) => !scan(child)) !== true;
  };

  for (const { name, initializer } of fields) {
    if (!scan(name) || (initializer && !scan(initializer))) return stored;
    if (api.isIdentifier(name) || api.isStringLiteral(name) || api.isPrivateIdentifier(name)) store(name.text);
  }
  if (!parameters.every(scan)) return stored;
  for (const statement of body?.statements ?? []) {
    let value: ts.Node = api.isExpressionStatement(statement) ? statement.expression : statement;
    const targets: string[] = [];
    while (api.isBinaryExpression(value) && value.operatorToken.kind === api.SyntaxKind.EqualsToken) {
      const { left } = value;
      if (isFieldOfThis(left)) targets.push(left.name.text);
      else if (!scan(left)) return stored;
      value = value.right;
    }
    if (!scan(value)) return stored;
    targets.forEach(store);
  }
  return stored;
}

const isFieldOfThis = (node: ts.Node): node is ts.PropertyAccessExpression =>
  api.isPropertyAccessExpression(node) && node.expression.kind === api.SyntaxKind.ThisKeyword;
