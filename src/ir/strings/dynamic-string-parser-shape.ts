// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";

/** `<recv>.replace(/_/g, "")`: the one regular-expression replace the string-number parser arms admit. */
export function isUnderscoreStripReplace(
  call: ts.CallExpression,
): call is ts.CallExpression & { readonly expression: ts.PropertyAccessExpression } {
  const [pattern, replacement] = call.arguments;
  return (
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === "replace" &&
    call.arguments.length === 2 &&
    pattern!.kind === ts.SyntaxKind.RegularExpressionLiteral &&
    pattern!.getText() === "/_/g" &&
    ts.isStringLiteralLike(replacement!) &&
    replacement.text === ""
  );
}
