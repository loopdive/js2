// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8886) The expressions that allocate memory of numbers: a typed array, and a table of number literals. */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { numericLiteralValue } from "../analysis/i32-slots.js";
import type { NumberBufferElement } from "../core/number-buffers.js";

/** The elements of a table are operands of one instruction. */
export const MAX_TABLE_LENGTH = 2 ** 12;

/** An element type, and what gives a literal's elements the bits they hold. */
export type Elements = readonly [NumberBufferElement, (values: readonly number[]) => Iterable<number>];
export const TABLE: Elements = ["float64", (values) => values];
/** The typed arrays laid out as they are. */
export const TYPED_ARRAYS: ReadonlyMap<string, Elements> = new Map<string, Elements>([
  ["Int8Array", ["int8", (values) => Int8Array.from(values)]],
  ["Uint8Array", ["uint8", (values) => Uint8Array.from(values)]],
  ["Int16Array", ["int16", (values) => Int16Array.from(values)]],
  ["Uint16Array", ["uint16", (values) => Uint16Array.from(values)]],
  ["Int32Array", ["int32", (values) => Int32Array.from(values)]],
  ["Uint32Array", ["uint32", (values) => Int32Array.from(values)]],
  ["Float32Array", ["float32", (values) => Float32Array.from(values)]],
  ["Float64Array", TABLE],
]);

export interface Allocation {
  /** The constructor of a typed array; a table has none. */
  readonly allocator?: ts.Identifier;
  /** What the elements come from: the table itself, or what the constructor gets. */
  readonly source: ts.Expression | View;
}

/** `new ArrayBuffer(byteLength), offset, length`: this memory has no name, and so no other view. */
export interface View {
  readonly allocator: ts.Identifier;
  readonly byteLength: ts.Expression;
  readonly offset?: ts.Expression;
  readonly length?: ts.Expression;
}

export const isView = (source: ts.Expression | View): source is View => "byteLength" in source;
export const isTable = (source: ts.Expression | View): source is ts.ArrayLiteralExpression =>
  !isView(source) && ts.isArrayLiteralExpression(source);

/** `[…]`, `new X(source)` or `new X(new ArrayBuffer(byteLength), offset, length)`. */
export function allocationIn(initializer: ts.Expression): Allocation | undefined {
  const value = skipOuterExpressions(initializer);
  if (ts.isArrayLiteralExpression(value)) return { source: value };
  const array = constructed(value);
  if (!array || array.args.length > 3) return undefined;
  const { allocator, args } = array;
  const [first, offset, length] = args;
  const memory = constructed(first!);
  if (memory?.allocator.text === "ArrayBuffer" && memory.args.length === 1)
    return { allocator, source: { allocator: memory.allocator, byteLength: memory.args[0]!, offset, length } };
  return args.length === 1 ? { allocator, source: skipOuterExpressions(first!) } : undefined;
}

/** `new X(…)` with arguments, none of them spread. */
function constructed(expression: ts.Expression) {
  const value = skipOuterExpressions(expression);
  if (!ts.isNewExpression(value) || !ts.isIdentifier(value.expression)) return undefined;
  const { expression: allocator, arguments: args } = value;
  return args?.length && !args.some(ts.isSpreadElement) ? { allocator, args } : undefined;
}

/** The numbers of a table. */
export function tableOf({ elements }: ts.ArrayLiteralExpression): readonly number[] | undefined {
  if (elements.length === 0 || elements.length > MAX_TABLE_LENGTH) return undefined;
  const values = elements.map(numericLiteralValue);
  return values.every((value) => value !== undefined) ? values : undefined;
}
