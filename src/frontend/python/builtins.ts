// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's built-in functions and those of `math`. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import type { PythonBody, PythonValue } from "./body.js";
import { joined, lengthOf, truth } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { asFloat, compared, floatConstant, numberOf, rangeOf } from "./numbers.js";
import { writeText } from "./runtime-calls.js";
import { hasOwnText, reprOf, textOf } from "./texts.js";
import type { Expression, NumberComparison } from "./syntax.js";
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
  (name: string, operator: NumberComparison): Builtin =>
  (body, args, at) => {
    if (args.length < 2 || args.some(({ type }) => type !== args[0]!.type || !isNumeric(type)))
      return refuse(`${name} takes two or more numbers of one type`, at);
    return args.reduce((best, next) =>
      body.choose(
        best.type,
        compared(body, operator, next, best).id,
        () => next.id,
        () => best.id,
      ),
    );
  };

const BUILTINS: Readonly<Record<string, Builtin>> = {
  len: ofValue("len", lengthOf),
  str: ofValue("str", (body, value, at) => ({
    type: "str",
    id: textOf(body, value, at),
  })),
  repr: ofValue("repr", (body, value, at) => ({
    type: "str",
    id: reprOf(body, value, at),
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

/** A function of `math` that takes every number, as JavaScript's function of the name does. */
const ofFloats =
  (name: "atan" | "atan2" | "cos" | "sin" | "tan", count = 1): Builtin =>
  (body, args, at) => {
    if (args.length !== count || !args.every(({ type }) => isNumeric(type)))
      return refuse(`math.${name} takes ${count === 1 ? "one number" : "two numbers"}`, at);
    const numbers = args.map((value) => numberOf(body, value).id);
    return { type: "float", id: body.builder.emitIntrinsic(`math.${name}`, numbers) };
  };

/** The same for one that takes no infinite angle: there it has no number to give, which Python reports. */
const ofAngle =
  (name: "cos" | "sin" | "tan"): Builtin =>
  (body, args, at) => {
    const { builder } = body;
    const result = ofFloats(name)(body, args, at);
    const size = builder.emitUnary("f64.abs", numberOf(body, args[0]!).id, F64);
    body.failIf(builder.emitBinary("f64.eq", size, floatConstant(body, Infinity), irBool()), "_math_domain_error");
    return result;
  };

const MATH: Readonly<Record<string, Builtin>> = {
  sin: ofAngle("sin"),
  cos: ofAngle("cos"),
  tan: ofAngle("tan"),
  atan: ofFloats("atan"),
  atan2: ofFloats("atan2", 2),
  sqrt: ofNumber("math.sqrt", (body, value) => {
    const { builder } = body;
    body.failIf(builder.emitBinary("f64.lt", value.id, floatConstant(body, 0), irBool()), "_math_domain_error");
    return { type: "float", id: builder.emitUnary("f64.sqrt", value.id, F64) };
  }),
  floor: ofNumber("math.floor", (body, value) =>
    value.type === "int" ? value : body.callPrelude("_floor_of_float", value),
  ),
};

export interface LibraryModule {
  readonly functions: Readonly<Record<string, Builtin>>;
  /** Its variables, each a `float`. */
  readonly constants: Readonly<Record<string, number>>;
}

/** The modules a program can import. */
export const LIBRARY: Readonly<Record<string, LibraryModule>> = {
  math: { functions: MATH, constants: { pi: Math.PI, tau: 2 * Math.PI, e: Math.E, inf: Infinity, nan: NaN } },
};

export const builtin = (name: string): Builtin | undefined =>
  Object.hasOwn(BUILTINS, name) ? BUILTINS[name] : undefined;

export function print(body: PythonBody, args: Args, keywords: ReadonlyMap<string, PythonValue>, at: Expression): void {
  const { builder } = body;
  for (const [name, { type }] of keywords)
    if ((name !== "sep" && name !== "end") || type !== "str") refuse(`print with '${name}' is not supported`, at);
  const separator = keywords.get("sep")?.id ?? builder.emitStringConst(" ");
  const end = keywords.get("end")?.id ?? builder.emitStringConst("\n");
  const parts = args.flatMap((value, index) => {
    const text = (): IrValueId => textOf(body, value, at);
    return index ? [() => separator, text] : [text];
  });
  parts.push(() => end);
  // Code of the program that makes a text can print or raise itself, behind what stands in front of the text.
  if (args.some(({ type }) => hasOwnText(type))) for (const part of parts) writeText(body, part());
  else
    writeText(
      body,
      joined(
        body,
        parts.map((part) => part()),
      ).id,
    );
}
