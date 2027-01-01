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

/** (#10846) A `fill` anywhere, whose value is `array` itself, or a `set` statement. */
export const arrayWrite = (call: ts.Node): ArrayFill | ArrayCopy | undefined =>
  fillCall(call) ?? (ts.isExpressionStatement(call.parent) ? copyCall(call) : undefined);

/** Such a call as a statement, so that not even a `fill` gives the array another name. */
export const writeStatement = (call: ts.Node): ArrayFill | ArrayCopy | undefined =>
  ts.isExpressionStatement(call.parent) ? arrayWrite(call) : undefined;

/** Whether `member`, read from `array`, is its length or the method of such a statement. */
export const isLengthOrWrite = (member: ts.PropertyAccessExpression, array: ts.Expression): boolean =>
  member.name.text === "length" || writeStatement(member.parent)?.array === array;

function fillCall(call: ts.Node): ArrayFill | undefined {
  const [array, value, start, end, ...rest] = partsOf(call, "fill");
  return array && value && !rest.length ? { method: "fill", array, value, start, end } : undefined;
}

function copyCall(call: ts.Node): ArrayCopy | undefined {
  const [array, source, offset, ...rest] = partsOf(call, "set");
  return array && source && !rest.length ? { method: "set", array, source, offset } : undefined;
}

/** The object of the call of `method` and its arguments; none for any other node. */
function partsOf(call: ts.Node, method: string): readonly ts.Expression[] {
  if (!ts.isCallExpression(call) || ts.isOptionalChain(call)) return [];
  const { expression: callee, arguments: args } = call;
  const isCallOf = ts.isPropertyAccessExpression(callee) && callee.name.text === method;
  return isCallOf && !args.some(ts.isSpreadElement) ? [callee.expression, ...args] : [];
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
