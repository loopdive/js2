// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { REGEXP_LINE_TERMINATOR_SOURCE } from "../../shared/contracts/regexp-line-terminator.js";
import { stripParens } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { propertyRead, thisRead } from "./property-patterns.js";

export interface RegExpLineTerminatorRangePlan {
  readonly receiver: ts.Expression;
  readonly keys: readonly [input: string, start: string, end: string];
}

const subjects = new WeakMap<ts.SourceFile, ReadonlySet<string>>();

function literalBindings(source: ts.SourceFile): ReadonlySet<string> {
  const prior = subjects.get(source);
  if (prior) return prior;
  const found = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
      const pattern = stripParens(declaration.initializer);
      if (ts.isRegularExpressionLiteral(pattern) && pattern.text === "/" + REGEXP_LINE_TERMINATOR_SOURCE + "/")
        found.add(declaration.name.text);
    }
  }
  subjects.set(source, found);
  return found;
}

/** The literal is a site hint; the live matcher and all reads skipped by the fast arm still require a runtime proof. */
export function planRegExpLineTerminatorRange(call: ts.CallExpression): RegExpLineTerminatorRangePlan | undefined {
  const method = call.expression;
  if (
    call.questionDotToken ||
    call.arguments.length !== 1 ||
    !ts.isPropertyAccessExpression(method) ||
    method.questionDotToken ||
    method.name.text !== "test" ||
    !ts.isIdentifier(method.expression)
  )
    return;
  const slice = stripParens(call.arguments[0]!);
  if (
    !ts.isCallExpression(slice) ||
    slice.questionDotToken ||
    slice.arguments.length !== 2 ||
    !ts.isPropertyAccessExpression(slice.expression) ||
    slice.expression.questionDotToken ||
    slice.expression.name.text !== "slice"
  )
    return;
  const input = propertyRead(slice.expression.expression, "read");
  const start = thisRead(slice.arguments[0], "read");
  const end = thisRead(slice.arguments[1], "read");
  if (
    input?.owner.kind !== ts.SyntaxKind.ThisKeyword ||
    !start ||
    !end ||
    !literalBindings(call.getSourceFile()).has(method.expression.text)
  )
    return;
  return { receiver: input.owner, keys: [input.key, start, end] };
}
