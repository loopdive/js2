// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's built-in functions. */
import { isMixed, plain } from "./mixed-members.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { askAny } from "./any.js";
import type { PythonBody, PythonValue } from "./body.js";
import { numberConstant, textConstant } from "./constants.js";
import { joined, lengthOf, truth } from "./containers.js";
import { hashInSet } from "./sets.js";
import { refuse } from "./diagnostics.js";
import { askFormats } from "./formats.js";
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
  if (!value) return numberConstant(body, 0);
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
    const areAlike = args.every(({ type }) => type === args[0]!.type);
    const numbers = areAlike ? args : args.map((arg) => (isMixed(arg) ? adapted(body, arg, "int") : arg));
    const given = args.some(isInteger) ? numbers.map((arg) => adapted(body, arg, INTEGER)) : numbers;
    if (given.length < 2 || given.some((value) => value.type !== given[0]!.type || !isNumber(plain(body, value))))
      return refuse(`${name} takes two or more numbers of one type`, at);
    return given.reduce((best, next) =>
      body.choose(
        best.type,
        comparedExactly(body, operator, plain(body, next), plain(body, best), at),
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
  // The number shows nowhere else, for that of a text or a tuple is another one than in CPython.
  hash: ofValue("hash", (body, value, at) =>
    body.isInMethod("__hash__") ? hashInSet(body, value, at) : refuse("hash() is only supported in a __hash__", at),
  ),
  ord: ofValue("ord", (body, value, at) =>
    value.type === "str" ? body.callPrelude("_ord", value) : refuse("ord takes one character", at),
  ),
  chr: ofValue("chr", (body, given, at) => {
    const value = shortInteger(body, given);
    return value.type === "int" ? body.callPrelude("_chr", value) : refuse("chr takes one int", at);
  }),
  abs: ofInteger(sizeOfInteger, (body, [given, ...more], at) => {
    if (!given || more.length || !isNumeric(given.type)) return refuse("abs takes one number", at);
    const value = numberOf(body, given);
    const id = body.builder.emitUnary("f64.abs", value.id, F64);
    if (value.type === "float") return { type: "float", id };
    const { min, max } = rangeOf(value);
    return {
      type: "int",
      id,
      range: { min: Math.max(0, min, -max), max: Math.max(-min, max) },
    };
  }),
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

export const builtin = (name: string): Builtin | undefined =>
  Object.hasOwn(BUILTINS, name) ? BUILTINS[name] : undefined;

export function print(body: PythonBody, args: Args, keywords: ReadonlyMap<string, PythonValue>, at: Expression): void {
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
