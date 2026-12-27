// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's operations on values whose types are not known: CPython's own code does them. */
import type { IrValueId } from "../../../ir/core/nodes.js";
import { irBool } from "../../../ir/numeric/boolean-brand.js";
import type { PythonBody, PythonValue } from "../body.js";
import { refuse } from "../diagnostics.js";
import { type ArithmeticOperator, type ComparisonOperator, type Node, type NumberComparison } from "../syntax.js";
import { F64, OBJECT } from "../types.js";
import { i32 } from "./runtime.js";

const ARITHMETIC: Readonly<Record<Exclude<ArithmeticOperator, "@">, string>> = {
  "+": "Add",
  "-": "Subtract",
  "*": "Multiply",
  "/": "TrueDivide",
  "//": "FloorDivide",
  "%": "Remainder",
  "**": "Power",
  "&": "And",
  "|": "Or",
  "^": "Xor",
  "<<": "Lshift",
  ">>": "Rshift",
};

/** `inPlace`: a list or a set on the left changes. */
export function arithmetic(
  body: PythonBody,
  operator: ArithmeticOperator,
  left: PythonValue,
  right: PythonValue,
  at: Node,
  inPlace = false,
): PythonValue {
  if (operator === "@") return refuse(`'${operator}' between objects is not supported yet`, at);
  const objects = body.objects!;
  const symbol = `PyNumber_${inPlace ? "InPlace" : ""}${ARITHMETIC[operator]}`;
  const modulus = operator === "**" ? [objects.none(body).id] : [];
  return objects.object(body, symbol, left.id, right.id, ...modulus);
}

/** `-operand`, `+operand` or `~operand` */
export const signed = (body: PythonBody, sign: "Negative" | "Positive" | "Invert", operand: PythonValue): PythonValue =>
  body.objects!.object(body, `PyNumber_${sign}`, operand.id);

/** The numbers of `Py_LT` and those behind it. */
const COMPARISONS: Readonly<Record<NumberComparison, number>> = { "<": 0, "<=": 1, "==": 2, "!=": 3, ">": 4, ">=": 5 };

export function comparison(
  body: PythonBody,
  operator: ComparisonOperator,
  left: PythonValue,
  right: PythonValue,
): PythonValue {
  const objects = body.objects!;
  switch (operator) {
    case "is":
    case "is not":
      return {
        type: "bool",
        id: body.builder.emitBinary(operator === "is" ? "i32.eq" : "i32.ne", left.id, right.id, irBool()),
      };
    case "in":
    case "not in": {
      const isNegated = i32(body, operator === "in" ? 0 : 1);
      return asBool(body, objects.object(body, "js2_contains", right.id, left.id, isNegated));
    }
    default: {
      const order = i32(body, COMPARISONS[operator]);
      return asBool(body, objects.object(body, "PyObject_RichCompare", left.id, right.id, order));
    }
  }
}

const asBool = (body: PythonBody, value: PythonValue): PythonValue => ({ type: "bool", id: truth(body, value) });

export function truth(body: PythonBody, value: PythonValue): IrValueId {
  const answer = body.objects!.checked(body, "PyObject_IsTrue", value.id);
  return body.builder.emitBinary("i32.ne", answer, i32(body, 0), irBool());
}

export const size = (body: PythonBody, value: PythonValue): PythonValue => ({
  type: "int",
  id: body.builder.emitUnary("f64.convert_i32_s", body.objects!.checked(body, "PyObject_Size", value.id), F64),
  range: { min: 0, max: 2 ** 31 - 1 },
});

export const text = (body: PythonBody, value: PythonValue, isRepr: boolean): PythonValue =>
  body.objects!.object(body, isRepr ? "PyObject_Repr" : "PyObject_Str", value.id);

export const formatted = (body: PythonBody, value: PythonValue, spec: PythonValue): PythonValue =>
  body.objects!.object(body, "PyObject_Format", value.id, spec.id);

export const item = (body: PythonBody, container: PythonValue, key: PythonValue): PythonValue =>
  body.objects!.object(body, "PyObject_GetItem", container.id, key.id);

export function setItem(body: PythonBody, container: PythonValue, key: PythonValue, value: PythonValue): void {
  body.objects!.checked(body, "PyObject_SetItem", container.id, key.id, value.id);
}

export function deleteItem(body: PythonBody, container: PythonValue, key: PythonValue): void {
  body.objects!.checked(body, "PyObject_DelItem", container.id, key.id);
}

export const attribute = (body: PythonBody, object: PythonValue, name: string, at: Node): PythonValue =>
  body.objects!.object(body, "PyObject_GetAttr", object.id, attributeName(body, name, at));

/** The text of a name that is no part of Python's own protocols, whose methods the library leaves out. */
function attributeName(body: PythonBody, name: string, at: Node): IrValueId {
  if (name.startsWith("__")) refuse(`the attribute '${name}' is not supported`, at);
  const objects = body.objects!;
  objects.mention(name);
  return objects.text(body, name).id;
}

export function list(body: PythonBody, values: readonly PythonValue[]): PythonValue {
  return filled(body, "js2_list", "PyList_SetItem", values);
}

export function tuple(body: PythonBody, values: readonly PythonValue[]): PythonValue {
  return filled(body, "PyTuple_New", "PyTuple_SetItem", values);
}

function filled(body: PythonBody, create: string, set: string, values: readonly PythonValue[]): PythonValue {
  const objects = body.objects!;
  const made = objects.object(body, create, i32(body, values.length));
  values.forEach((value, index) => objects.checked(body, set, made.id, i32(body, index), body.ownership.claim(value)));
  return made;
}

export function dict(
  body: PythonBody,
  entries: readonly (() => { readonly key: PythonValue; readonly value: PythonValue })[],
): PythonValue {
  const objects = body.objects!;
  const made = objects.object(body, "js2_dict");
  for (const entry of entries) {
    const { key, value } = entry();
    objects.checked(body, "PyDict_SetItem", made.id, key.id, value.id);
  }
  return made;
}

export const slice = (body: PythonBody, bounds: readonly PythonValue[]): PythonValue =>
  body.objects!.object(body, "PySlice_New", ...bounds.map(({ id }) => id));

export interface CallArguments {
  readonly values: readonly PythonValue[];
  readonly named: readonly { readonly name: string; readonly value: PythonValue }[];
}

/** Call a built-in function or type. */
export function callBuiltin(body: PythonBody, name: string, args: CallArguments): PythonValue {
  const { id } = body.objects!.builtin(body, name);
  return call(body, "js2_call", id, [], args);
}

export const callMethod = (
  body: PythonBody,
  object: PythonValue,
  name: string,
  args: CallArguments,
  at: Node,
): PythonValue => call(body, "js2_call_method", attributeName(body, name, at), [object], args);

function call(
  body: PythonBody,
  symbol: string,
  callee: IrValueId,
  first: readonly PythonValue[],
  { values, named }: CallArguments,
): PythonValue {
  const objects = body.objects!;
  const positional = [...first, ...values];
  const names = named.length
    ? objects.texts(
        body,
        named.map(({ name }) => name),
      ).id
    : i32(body, 0);
  [...positional, ...named.map(({ value }) => value)].forEach(({ id }, index) =>
    objects.callWithoutResult(body, "js2_argument", i32(body, index), id),
  );
  return objects.object(body, symbol, callee, i32(body, positional.length), names);
}

/** Refuse more `values` than the library takes at once, one of which can be the object of a method. */
export function requireRoom(body: PythonBody, values: readonly Node[], what: string): void {
  const most = body.objects!.library.maxArguments - 1;
  if (values.length > most) refuse(`more than ${most} ${what} are not supported here`, values[most]!);
}

/** The `count` values that `iterable` has to give. */
export function unpacked(body: PythonBody, iterable: PythonValue, count: number, at: Node): PythonValue[] {
  requireRoom(body, new Array<Node>(count).fill(at), "targets");
  const objects = body.objects!;
  objects.checked(body, "js2_unpack", iterable.id, i32(body, count));
  return Array.from({ length: count }, (_, index) =>
    body.ownership.own(objects.call(body, "js2_unpacked", i32(body, index))),
  );
}

export const iterator = (body: PythonBody, iterable: PythonValue): PythonValue =>
  body.objects!.object(body, "PyObject_GetIter", iterable.id);

/** The next value with a reference, or null at the end and after an exception. */
export const next = (body: PythonBody, iterator: IrValueId): IrValueId =>
  body.objects!.call(body, "js2_next", iterator);

/** Raise the exception that ended an iteration. */
export function requireNoException(body: PythonBody): void {
  const failed = body.objects!.call(body, "js2_has_failed");
  body.failIf(body.builder.emitBinary("i32.ne", failed, i32(body, 0), irBool()), "_object_error");
}
