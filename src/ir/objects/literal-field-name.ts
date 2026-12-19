// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { unwrap } from "../classes/fnctor-graph-model.js";

/** Literal property name of a member access (`o.x`, `o["x"]`), or `undefined` for a dynamic key. */
export function literalFieldName(target: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined {
  if (ts.isPropertyAccessExpression(target)) {
    return ts.isPrivateIdentifier(target.name) ? undefined : target.name.text;
  }
  const key = unwrap(target.argumentExpression);
  if (ts.isStringLiteral(key) || key.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral) {
    return (key as ts.StringLiteral).text;
  }
  return undefined;
}
