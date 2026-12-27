// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The operations on a value that only the run knows (`any.ts`), where that is an object of CPython. */
import { ORDERS, SUMS } from "../any-code.js";
import type { PythonBody, PythonValue } from "../body.js";
import { refuse } from "../diagnostics.js";
import type { ArithmeticOperator, ComparisonOperator, Node } from "../syntax.js";
import { boxed } from "./conversions.js";
import { arithmetic, comparison, deleteItem, item, setItem, signed, size, slice, text } from "./operations.js";

/** Undefined: it returns nothing. */
type Operation = (body: PythonBody, args: readonly PythonValue[], at: Node) => PythonValue | undefined;

const ordered =
  (operator: ComparisonOperator): Operation =>
  (body, [left, right]) =>
    comparison(body, operator, left!, right!);

const calculated =
  (operator: ArithmeticOperator): Operation =>
  (body, [left, right], at) =>
    arithmetic(body, operator, left!, right!, at);

const shown =
  (isRepr: boolean): Operation =>
  (body, [value]) =>
    body.callPrelude("_text_of_object", text(body, value!, isRepr));

const named = <Operator extends string>(
  names: Readonly<Partial<Record<Operator, string>>>,
  operation: (operator: Operator) => Operation,
): Readonly<Record<string, Operation>> =>
  Object.fromEntries(Object.entries(names).map(([operator, name]) => [name, operation(operator as Operator)]));

/** By the names of the functions in `any-code.ts`. */
const OPERATIONS: Readonly<Record<string, Operation>> = {
  ...named(ORDERS, ordered),
  ...named(SUMS, calculated),
  _same: ordered("=="),
  _contains: (body, [container, value]) => comparison(body, "in", value!, container!),
  _length: (body, [value]) => size(body, value!),
  _item: (body, [of, index]) => item(body, of!, index!),
  _part: (body, [of, start, stop]) => item(body, of!, slice(body, [start!, stop!, body.runtime!.none(body)])),
  _set_item: (body, [of, index, value]) => {
    setItem(body, of!, index!, value!);
    return undefined;
  },
  _delete_item: (body, [of, index]) => {
    deleteItem(body, of!, index!);
    return undefined;
  },
  _negative: (body, [value]) => signed(body, "Negative", value!),
  _text: shown(false),
  _repr: shown(true),
};

export function runObject(
  body: PythonBody,
  name: string,
  args: readonly PythonValue[],
  at: Node,
): PythonValue | undefined {
  const operation = Object.hasOwn(OPERATIONS, name) ? OPERATIONS[name]! : undefined;
  if (!operation) return refuse("this is not supported with an object of an unknown type", at);
  return operation(
    body,
    args.map((arg) => boxed(body, arg, at)),
    at,
  );
}
