// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's built-in functions and those of `math`. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import { askAny } from "./any.js";
import type { PythonBody, PythonValue } from "./body.js";
import { textConstant } from "./constants.js";
import { joined, lengthOf, truth } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { askFormats } from "./formats.js";
import { MATH_MODULE } from "./library.js";
import { numberCallError } from "./number-calls.js";
import { numericMethod } from "./special-methods.js";
import { asFloat, floatConstant, intConstant, numberOf, rangeOf } from "./numbers.js";
import { isInteger, isNumber, shortInteger } from "./objects/integer-values.js";
import { comparedExactly, floatOfInteger, sizeOfInteger } from "./objects/integers.js";
import { writeText } from "./runtime-calls.js";
import { hasOwnText, reprOf, textOf } from "./texts.js";
import type { Expression, NumberComparison } from "./syntax.js";
import { F64, INTEGER, isNumeric, OBJECT } from "./types.js";
import { adapted } from "./unions.js";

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

/** A function that gives a text. That of an object can have characters which a `str` of a known type cannot. */
const ofShown = (name: string, call: typeof textOf): Builtin =>
  ofValue(name, (body, value, at) =>
    value.type === OBJECT
      ? refuse(`${name} of an object is not supported`, at)
      : { type: "str", id: call(body, value, at) },
  );

/** For a function that gives an `int`: that of a `float` or a text can be too large for a number where nothing has a type. */
const ofShortNumber =
  (call: Builtin): Builtin =>
  (body, args, at) =>
    body.objects && body.hasLongIntegers && (args[0]?.type === "float" || args[0]?.type === "str")
      ? refuse("an integer of any length is not supported", at)
      : call(body, args, at);

const toInt: Builtin = (body, args, at) => {
  const [value, base] = args;
  if (!value) return intConstant(body, 0);
  if (base) {
    const index = numericMethod(body, base, "base", at) ?? base;
    const radix = numberOf(body, shortInteger(body, index));
    if (value.type !== "str" || radix.type !== "int") return askAny(body, "_int_with_base", [value, radix], at);
    return body.callPrelude("_int_of_text", value, radix);
  }
  if (value.type === "str") return body.callPrelude("_int_of_text", value, intConstant(body, 10));
  if (value.type === "float") return body.callPrelude("_int_of_float", value);
  if (isNumeric(value.type)) return numberOf(body, value);
  return numericMethod(body, value, "int", at) ?? askAny(body, "_to_int", args, at);
};

const toFloat: Builtin = (body, args, at) => {
  const [value] = args;
  if (!value) return { type: "float", id: floatConstant(body, 0) };
  if (value.type === "str") return body.callPrelude("_float_of_text", value);
  const scalar = numericMethod(body, value, "float", at) ?? value;
  return isNumeric(scalar.type) ? asFloat(body, scalar) : askAny(body, "_to_float", args, at);
};

const conversion =
  (name: "int" | "float", convert: Builtin): Builtin =>
  (body, args, at) => {
    if (at.kind === "call") {
      const error = numberCallError(
        name,
        at.args.length,
        at.keywords.map((k) => k.name!),
      );
      if (error) {
        body.runPrelude("_conversion_error", textConstant(body, error));
        return { type: name, id: floatConstant(body, 0) };
      }
    }
    return convert(body, args, at);
  };

/** `ofLong` does it for an integer of any length. */
const ofInteger =
  (ofLong: (body: PythonBody, value: PythonValue, at: Expression) => PythonValue, ofShort: Builtin): Builtin =>
  (body, args, at) =>
    args.length === 1 && isInteger(args[0]!) ? ofLong(body, args[0]!, at) : ofShort(body, args, at);

/** The first of the arguments that no other one precedes in the order of `operator`. */
const extreme =
  (name: string, operator: NumberComparison): Builtin =>
  (body, args, at) => {
    const given = args.some(isInteger) ? args.map((arg) => adapted(body, arg, INTEGER)) : args;
    if (given.length < 2 || given.some((value) => value.type !== given[0]!.type || !isNumber(value)))
      return refuse(`${name} takes two or more numbers of one type`, at);
    return given.reduce((best, next) =>
      body.choose(
        best.type,
        comparedExactly(body, operator, next, best, at),
        () => next.id,
        () => best.id,
      ),
    );
  };

/** A function of one `int`, which gives its text in the format `spec`. */
const ofFormat = (name: string, spec: string): Builtin =>
  ofValue(name, (body, value, at) =>
    value.type === "int" || value.type === "bool"
      ? askFormats(body, "format", [value, textConstant(body, spec)], at)
      : refuse(`${name} takes an int`, at),
  );

const BUILTINS: Readonly<Record<string, Builtin>> = {
  len: ofValue("len", lengthOf),
  str: ofShown("str", textOf),
  repr: ofShown("repr", reprOf),
  bool: ofValue("bool", (body, value) => ({
    type: "bool",
    id: truth(body, value),
  })),
  float: conversion("float", ofInteger(floatOfInteger, toFloat)),
  int: conversion(
    "int",
    ofInteger((_, value) => value, ofShortNumber(toInt)),
  ),
  ord: ofValue("ord", (body, value, at) =>
    value.type === "str" ? body.callPrelude("_ord", value) : refuse("ord takes one character", at),
  ),
  chr: ofValue("chr", (body, given, at) => {
    const value = shortInteger(body, given);
    return value.type === "int" ? body.callPrelude("_chr", value) : refuse("chr takes one int", at);
  }),
  abs: ofInteger(
    sizeOfInteger,
    ofNumber("abs", (body, value) => {
      const id = body.builder.emitUnary("f64.abs", value.id, F64);
      if (value.type === "float") return { type: "float", id };
      const { min, max } = rangeOf(value);
      return {
        type: "int",
        id,
        range: { min: Math.max(0, min, -max), max: Math.max(-min, max) },
      };
    }),
  ),
  round: ofShortNumber((body, [value, places, ...more], at) => {
    if (!value || more.length || !isNumeric(value.type) || (places && places.type !== "int"))
      return refuse("round takes a number and an int", at);
    return places ? askFormats(body, "round_to", [value, places], at) : askFormats(body, "round", [value], at);
  }),
  format: (body, [value, spec, ...more], at) =>
    value && spec?.type === "str" && !more.length
      ? askFormats(body, "format", [value, spec], at)
      : refuse("format takes a value and a text", at),
  bin: ofFormat("bin", "#b"),
  oct: ofFormat("oct", "#o"),
  hex: ofFormat("hex", "#x"),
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

/** One that is written in Python (`math-code.ts`). */
const written =
  (name: string, count = 1): Builtin =>
  (body, args, at) =>
    args.length === count && args.every(({ type }) => isNumeric(type))
      ? body.callLibrary(
          MATH_MODULE,
          name,
          args.map((value) => numberOf(body, value)),
          at,
        )!
      : refuse(`math.${name} takes ${count === 1 ? "one number" : "two numbers"}`, at);

const [LOG, LOG_TO] = [written("log"), written("_log_to", 2)];

const MATH: Readonly<Record<string, Builtin>> = {
  acos: written("acos"),
  ceil: written("ceil"),
  exp: written("exp"),
  fabs: written("fabs"),
  isfinite: written("isfinite"),
  isnan: written("isnan"),
  isinf: written("isinf"),
  copysign: written("copysign", 2),
  log: (body, args, at) => (args.length === 2 ? LOG_TO : LOG)(body, args, at),
  log2: written("log2"),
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
    const constant = textConstant(body, standard);
    return value ? body.callPrelude("_str_or", value, constant).id : constant.id;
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
