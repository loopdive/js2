// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9107) Which uses of a typed array and of its constructor hand out neither the array nor its prototype. */
import { identifierIndex } from "../../shared/callee-name-index.js";
import { ts } from "../../ts-api.js";

/** `array.fill(value, start, end)` */
export interface ArrayFill {
  readonly method: "fill";
  readonly array: ts.Expression;
  readonly value: ts.Expression;
  readonly start?: ts.Expression;
  readonly end?: ts.Expression;
}

/** (#9978) `array.set(source, offset)` */
export interface ArrayCopy {
  readonly method: "set";
  readonly array: ts.Expression;
  readonly source: ts.Expression;
  readonly offset?: ts.Expression;
}

/** The statement that stores into `array` by a method. A `fill` answers the array, so any other place gives it another name. */
export function writeStatement(call: ts.Node): ArrayFill | ArrayCopy | undefined {
  if (!ts.isCallExpression(call) || ts.isOptionalChain(call) || !ts.isExpressionStatement(call.parent))
    return undefined;
  const { expression: callee, arguments: args } = call;
  if (!ts.isPropertyAccessExpression(callee) || args.some(ts.isSpreadElement)) return undefined;
  const array = callee.expression;
  const [first, second, third] = args;
  if (!first) return undefined;
  if (callee.name.text === "fill" && args.length <= 3)
    return { method: "fill", array, value: first, start: second, end: third };
  if (callee.name.text === "set" && args.length <= 2) return { method: "set", array, source: first, offset: second };
  return undefined;
}

/** (#9978) The array into which a `set` statement copies the elements of `source`. */
export function copyTarget(source: ts.Expression): ts.Expression | undefined {
  const write = writeStatement(source.parent);
  return write?.method === "set" && write.source === source ? write.array : undefined;
}

/** The program only makes arrays with the constructor, so their prototype is what the realm made it. */
export const isOnlyConstructed = (maker: string, files: readonly ts.SourceFile[]): boolean =>
  files.every((file) =>
    (identifierIndex(file).get(maker) ?? []).every(
      (name) =>
        ts.isTypeReferenceNode(name.parent) || (ts.isNewExpression(name.parent) && name.parent.expression === name),
    ),
  );
