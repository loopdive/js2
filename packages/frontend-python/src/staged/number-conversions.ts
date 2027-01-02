// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's int and float constructors during staged evaluation. */
import { refuse } from "../diagnostics.js";
import { NUMBER_METHODS, numberCallError, numberResultError } from "../number-calls.js";
import type { Node } from "../syntax.js";
import { asFloat } from "./wide-integers.js";
import { toInteger } from "./arithmetic.js";
import { isBuffer, snapshot } from "./buffers.js";
import type { Call } from "./builtins.js";
import { raise } from "./errors.js";
import { type Evaluator, positional } from "./evaluator.js";
import { calledLater } from "./scalars.js";
import { type Signature, takes } from "./signatures.js";
import { float, int, isNumber, isScalar, type Scalar, str, typeName, type Value } from "./values.js";

type Kind = "int" | "float";

/** Share the grammar and retain the original value for repr in errors. */
function parseNumber(run: Evaluator, at: Node, text: Value, base?: Value): Value {
  const kind = base ? "int" : "float";
  const buffer = isBuffer(text);
  const name = buffer ? "_parse_" + kind : base ? "_limited_int" : "_float_of_text";
  const method = run.textMethods().get(name);
  if (!method) return refuse("missing numeric conversion " + name, at);
  const args = [text];
  if (buffer) {
    const data = snapshot(text, at);
    // PyLong_FromString reports the copied bytes. float reports the original object.
    if (base) args[0] = data;
    args.push(str(/[\x80-\xff]/.test(data.value) ? "" : data.value.trim()));
  }
  if (base) args.push(base, int(run.digitLimit));
  return run.call(method, positional(...args), at);
}

export function numericMethod(run: Evaluator, value: Value, name: string, at: Node): Value | undefined {
  const result = run.special(value, name, [], at);
  if (!result) return undefined;
  const wanted = NUMBER_METHODS.get(name)!;
  if ((isScalar(result) || result.kind === "wide") && typeName(result) === wanted) return result;
  if (wanted === "int" && result.kind === "bool") return int(Number(result.value));
  if (wanted === "int" && result.kind === "dynamic" && result.type === "bool")
    return calledLater(run.residual, "int", "int", [result]);
  return raise("TypeError", numberResultError(name, typeName(value), typeName(result)), at);
}

/** Runtime int() in the typed prelude uses the interpreter default. */
function runtimeInt(run: Evaluator, text: Scalar, base: Scalar, at: Node) {
  if (run.digitLimit !== 4300) return refuse("runtime int() from text with a custom digit limit", at);
  return calledLater(run.residual, "int", "int", [text, base]);
}

function withBase(run: Evaluator, value: Value, base: Value, at: Node): Value {
  const index = numericMethod(run, base, "__index__", at) ?? base;
  if (index.kind === "dynamic") {
    if (value.kind === "str" || (value.kind === "dynamic" && value.type === "str"))
      return runtimeInt(run, value, index, at);
    return refuse("int() needs a known base here", at);
  }
  if (index.kind !== "int" && index.kind !== "bool" && index.kind !== "wide")
    return raise("TypeError", `'${typeName(index)}' object cannot be interpreted as an integer`, at);
  const radix = Number(index.value);
  if (radix !== 0 && (radix < 2 || radix > 36))
    return raise("ValueError", "int() base must be >= 2 and <= 36, or 0", at);
  if (value.kind === "dynamic" && value.type === "str") return runtimeInt(run, value, int(radix), at);
  if (value.kind !== "str" && value.kind !== "bytes" && value.kind !== "bytearray")
    return raise("TypeError", "int() can't convert non-string with explicit base", at);
  return parseNumber(run, at, value, int(radix));
}

function convert(run: Evaluator, name: Kind, value: Value, at: Node): Value {
  if (value.kind === "str" || (isBuffer(value) && (value.kind !== "memoryview" || value.check(at).contiguous)))
    return parseNumber(run, at, value, name === "int" ? int(10) : undefined);
  const result = numericMethod(run, value, `__${name}__`, at);
  if (result) return result;
  const given = numericMethod(run, value, "__index__", at) ?? value;
  if (name === "int" && given.kind === "dynamic" && given.type === "str") return runtimeInt(run, given, int(10), at);
  if (given.kind === "dynamic") return given.type === name ? given : calledLater(run.residual, name, name, [given]);
  if (given.kind === "wide") return name === "int" ? given : asFloat(given.value, at);
  if (isNumber(given))
    return name === "int" ? toInteger(Number(given.value), Math.trunc, at) : float(Number(given.value));
  const types = name === "int" ? "a string, a bytes-like object or a real number" : "a string or a real number";
  return raise("TypeError", `${name}() argument must be ${types}, not '${typeName(given)}'`, at);
}

import { asNumber } from "./split-integers.js";
export function conversion(name: Kind): Signature<Call> {
  return takes<Call>(
    [0, Infinity],
    (run, args, at, keywords) => {
      const error = numberCallError(name, args.length, [...keywords.keys()]);
      if (error) return raise("TypeError", error, at);
      const [value, second] = args;
      if (!value) return name === "int" ? int(0) : float(0);
      const base = second ?? keywords.get("base");
      if (value.kind === "split integer" && !base) return name === "int" ? value : asNumber(run.residual, value, at);
      return base ? withBase(run, value, base, at) : convert(run, name, value, at);
    },
    "**",
  );
}
