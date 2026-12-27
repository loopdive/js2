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
import { F64, isNumeric, OBJECT, type ValueType } from "./types.js";

type Args = readonly PythonValue[];
interface Builtin {
  /** Whether it has a translation for arguments of these types. `hasLongIntegers`: also for a result of any length. */
  takes(args: Args, hasLongIntegers: boolean): boolean;
  /** Refuses what it does not take. */
  lower(body: PythonBody, args: Args, at: Expression): PythonValue;
}

/** A function of exactly one value that is `supported`. */
function ofOne(
  problem: string,
  supported: (type: ValueType) => boolean,
  call: (body: PythonBody, value: PythonValue, at: Expression) => PythonValue,
): Builtin {
  const takes = (args: Args): boolean => args.length === 1 && supported(args[0]!.type);
  return { takes, lower: (body, args, at) => (takes(args) ? call(body, args[0]!, at) : refuse(problem, at)) };
}

const ofNumber = (name: string, call: (body: PythonBody, value: PythonValue) => PythonValue): Builtin =>
  ofOne(`${name} takes one number`, isNumeric, (body, value) => call(body, numberOf(body, value)));

const ofValue = (
  name: string,
  call: (body: PythonBody, value: PythonValue, at: Expression) => PythonValue,
  supported: (type: ValueType) => boolean = () => true,
): Builtin => ofOne(`${name} takes one value`, supported, call);

/** The first of the arguments that no other one precedes in the order of `operator`. */
function extreme(name: string, operator: NumberComparison): Builtin {
  const takes = (args: Args): boolean =>
    args.length >= 2 && args.every(({ type }) => type === args[0]!.type && isNumeric(type));
  const smaller = (body: PythonBody, best: PythonValue, next: PythonValue): PythonValue =>
    body.choose(
      best.type,
      compared(body, operator, next, best).id,
      () => next.id,
      () => best.id,
    );
  return {
    takes,
    lower: (body, args, at) =>
      takes(args)
        ? args.reduce((best, next) => smaller(body, best, next))
        : refuse(`${name} takes two or more numbers of one type`, at),
  };
}

/** The text of an object can have characters that a `str` of a known type cannot. */
const isNoObject = (type: ValueType): boolean => type !== OBJECT;

const int = ofNumber("int", (body, value) => (value.type === "int" ? value : body.callPrelude("_int_of_float", value)));

const BUILTINS: Readonly<Record<string, Builtin>> = {
  len: ofValue("len", lengthOf),
  str: ofValue("str", (body, value, at) => ({ type: "str", id: textOf(body, value, at) }), isNoObject),
  repr: ofValue("repr", (body, value, at) => ({ type: "str", id: reprOf(body, value, at) }), isNoObject),
  bool: ofValue("bool", (body, value) => ({
    type: "bool",
    id: truth(body, value),
  })),
  float: ofNumber("float", asFloat),
  int: {
    ...int,
    takes: (args, hasLongIntegers) => int.takes(args, false) && !(hasLongIntegers && args[0]!.type === "float"),
  },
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
function ofFloats(name: "atan" | "atan2" | "cos" | "sin" | "tan", count = 1): Builtin {
  const takes = (args: Args): boolean => args.length === count && args.every(({ type }) => isNumeric(type));
  return {
    takes,
    lower: (body, args, at) => {
      if (!takes(args)) return refuse(`math.${name} takes ${count === 1 ? "one number" : "two numbers"}`, at);
      const numbers = args.map((value) => numberOf(body, value).id);
      return { type: "float", id: body.builder.emitIntrinsic(`math.${name}`, numbers) };
    },
  };
}

/** The same for one that takes no infinite angle: there it has no number to give, which Python reports. */
function ofAngle(name: "cos" | "sin" | "tan"): Builtin {
  const { takes, lower } = ofFloats(name);
  return {
    takes,
    lower: (body, args, at) => {
      const { builder } = body;
      const result = lower(body, args, at);
      const size = builder.emitUnary("f64.abs", numberOf(body, args[0]!).id, F64);
      body.failIf(builder.emitBinary("f64.eq", size, floatConstant(body, Infinity), irBool()), "_math_domain_error");
      return result;
    },
  };
}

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
    if ((name !== "sep" && name !== "end") || (type !== "str" && type !== OBJECT))
      refuse(`print with '${name}' is not supported`, at);
  const text = (name: string, standard: string): IrValueId => {
    const value = keywords.get(name);
    if (value && value.type !== OBJECT) return value.id;
    const id = builder.emitStringConst(standard);
    return value ? body.callPrelude("_str_or", value, { type: "str", id }).id : id;
  };
  const separator = text("sep", " ");
  const end = text("end", "\n");
  const parts = args.flatMap((value, index) => {
    const shown = (): IrValueId => textOf(body, value, at);
    return index ? [() => separator, shown] : [shown];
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
