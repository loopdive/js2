// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's built-in functions and those of `math`. */
import { irBool } from "../../ir/numeric/boolean-brand.js";
import type { PythonBody, PythonValue } from "./body.js";
import { joined, lengthOf, textOf, truth } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { asFloat, compared, numberOf, rangeOf } from "./numbers.js";
import { writeText } from "./runtime-calls.js";
import type { ComparisonOperator, Expression } from "./syntax.js";
import { F64, isNumeric } from "./types.js";

type Args = readonly PythonValue[];
type Builtin = (body: PythonBody, args: Args, at: Expression) => PythonValue;

/** A function of exactly one number. */
const ofNumber =
  (name: string, call: (body: PythonBody, value: PythonValue) => PythonValue): Builtin =>
  (body, [value, ...more], at) =>
    value && !more.length && isNumeric(value.type)
      ? call(body, numberOf(body, value))
      : refuse(`${name} takes one number`, at);

/** A function of exactly one value. */
const ofValue =
  (name: string, call: (body: PythonBody, value: PythonValue, at: Expression) => PythonValue): Builtin =>
  (body, [value, ...more], at) =>
    value && !more.length ? call(body, value, at) : refuse(`${name} takes one value`, at);

/** The first of the arguments that no other one precedes in the order of `operator`. */
const extreme =
  (name: string, operator: ComparisonOperator): Builtin =>
  (body, args, at) => {
    if (args.length < 2 || args.some(({ type }) => type !== args[0]!.type || !isNumeric(type)))
      return refuse(`${name} takes two or more numbers of one type`, at);
    return args.reduce((best, next) =>
      body.choose(
        best.type,
        compared(body, operator, next, best, at).id,
        () => next.id,
        () => best.id,
      ),
    );
  };

const BUILTINS: Readonly<Record<string, Builtin>> = {
  len: ofValue("len", lengthOf),
  str: ofValue("str", (body, value) => ({
    type: "str",
    id: textOf(body, value),
  })),
  bool: ofValue("bool", (body, value) => ({
    type: "bool",
    id: truth(body, value),
  })),
  float: ofNumber("float", asFloat),
  int: ofNumber("int", (body, value) => (value.type === "int" ? value : body.callPrelude("_int_of_float", value))),
  abs: ofNumber("abs", (body, value) => {
    const id = body.builder.emitUnary("f64.abs", value.id, F64);
    if (value.type === "float") return { type: "float", id };
    const { min, max } = rangeOf(value);
    return {
      type: "int",
      id,
      range: { min: Math.max(0, min, -max), max: Math.max(-min, max) },
    };
  }),
  min: extreme("min", "<"),
  max: extreme("max", ">"),
};

const MATH: Readonly<Record<string, Builtin>> = {
  sqrt: ofNumber("math.sqrt", (body, value) => {
    const { builder } = body;
    const zero = builder.emitConst({ kind: "f64", value: 0 }, F64);
    body.failIf(builder.emitBinary("f64.lt", value.id, zero, irBool()), "_math_domain_error");
    return { type: "float", id: builder.emitUnary("f64.sqrt", value.id, F64) };
  }),
  floor: ofNumber("math.floor", (body, value) =>
    value.type === "int" ? value : body.callPrelude("_floor_of_float", value),
  ),
};

/** The modules a program can import. */
export const LIBRARY: Readonly<Record<string, Readonly<Record<string, Builtin>>>> = { math: MATH };

export const builtin = (name: string): Builtin | undefined =>
  Object.hasOwn(BUILTINS, name) ? BUILTINS[name] : undefined;

export function print(body: PythonBody, args: Args, keywords: ReadonlyMap<string, PythonValue>, at: Expression): void {
  const { builder } = body;
  for (const [name, { type }] of keywords)
    if ((name !== "sep" && name !== "end") || type !== "str") refuse(`print with '${name}' is not supported`, at);
  const separator = keywords.get("sep")?.id ?? builder.emitStringConst(" ");
  const end = keywords.get("end")?.id ?? builder.emitStringConst("\n");
  const texts = args.flatMap((value, index) => (index ? [separator, textOf(body, value)] : [textOf(body, value)]));
  writeText(body, joined(body, [...texts, end]).id);
}
