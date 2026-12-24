// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9107) Which uses of a typed array and of its constructor hand out neither the array nor its prototype. */
import { isNonReferenceName } from "../../shared/binding-writes.js";
import { identifierIndex } from "../../shared/callee-name-index.js";
import { ts } from "../../ts-api.js";

export interface ArrayFill {
  readonly array: ts.Expression;
  readonly value: ts.Expression;
}

/** The statement `array.fill(value)`. The call answers the array, so any other place gives it another name. */
export function fillStatement(call: ts.Node): ArrayFill | undefined {
  if (!ts.isCallExpression(call) || ts.isOptionalChain(call) || !ts.isExpressionStatement(call.parent))
    return undefined;
  const { expression: callee, arguments: args } = call;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "fill") return undefined;
  const [value] = args;
  return value && args.length === 1 && !ts.isSpreadElement(value) ? { array: callee.expression, value } : undefined;
}

export function referencesTo(name: string, file: ts.SourceFile): readonly ts.Identifier[] {
  return (identifierIndex(file).get(name) ?? []).filter((identifier) => !isNonReferenceName(identifier));
}

/** The program only makes arrays with the constructor, so their prototype is what the realm made it. */
export const isOnlyConstructed = (maker: string, files: readonly ts.SourceFile[]): boolean =>
  files.every((file) =>
    (identifierIndex(file).get(maker) ?? []).every(
      (name) =>
        ts.isTypeReferenceNode(name.parent) || (ts.isNewExpression(name.parent) && name.parent.expression === name),
    ),
  );
