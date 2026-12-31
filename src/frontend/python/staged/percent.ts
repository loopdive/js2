// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** One parser and conversion order for str, bytes and bytearray interpolation. */
import { refuse } from "../diagnostics.js";
import { percentParts } from "../percent.js";
import type { Node } from "../syntax.js";
import { isBuffer, snapshot } from "./buffers.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { itemOf } from "./items.js";
import { indexOf } from "./indices.js";
import { asciiOf, formatted, joined, reprOf, textOf } from "./text.js";
import { bytes, int, type Scalar, str, typeName, type Value } from "./values.js";

function character(run: Evaluator, item: Value, binary: boolean, at: Node): Scalar {
  if (!binary && item.kind === "str" && [...item.value].length === 1) return item;
  if (binary && (item.kind === "bytes" || item.kind === "bytearray") && item.value.length === 1) return str(item.value);
  const number = indexOf(run, item, at);
  if (number.kind === "dynamic") return refuse("%c needs a known character", at);
  if (number.kind !== "int" && number.kind !== "bool" && number.kind !== "wide")
    return raise(
      "TypeError",
      binary ? "%c requires an integer in range(256) or a single byte" : "%c requires int or char",
      at,
    );
  const code = Number(number.value);
  if (code < 0 || code >= (binary ? 256 : 0x110000))
    return raise("OverflowError", binary ? "%c arg not in range(256)" : "%c arg not in range(0x110000)", at);
  return str(String.fromCodePoint(code));
}

function forBytes(run: Evaluator, item: Value, at: Node): Scalar {
  const value = run.special(item, "__bytes__", [], at) ?? item;
  if (isBuffer(value)) return str(snapshot(value, at).value);
  return raise(
    "TypeError",
    "%b requires a bytes-like object, or an object that implements __bytes__, not '" + typeName(item) + "'",
    at,
  );
}

export function percentFormatted(run: Evaluator, text: string, value: Value, at: Node, binary = false): Scalar {
  if (value.kind === "dict" && /%\([^)]*\)$/.test(text)) return raise("ValueError", "incomplete format", at);
  const tuple = value.kind === "instance" ? value.tupleValue : value.kind === "tuple" ? value : undefined;
  const values = tuple ? [...tuple.items] : [value];
  const parts = percentParts(text, at, binary, value.kind === "dict").map((part) => {
    if (typeof part === "string") return str(part);
    if (part.key !== undefined) values.length = 0;
    const given =
      part.key !== undefined
        ? itemOf(run, value, binary ? bytes(part.key) : str(part.key), at)
        : (values.shift() ?? raise("TypeError", "not enough arguments for format string", at));
    const { code, spec } = part;
    if (code === "c") return formatted(run, character(run, given, binary, at), spec, at);
    if ("srab".includes(code)) {
      const convert =
        code === "s" || code === "b" ? (binary ? forBytes : textOf) : code === "a" || binary ? asciiOf : reprOf;
      return formatted(run, convert(run, given, at), spec, at);
    }
    const method = "diu".includes(code) ? "__int__" : "oxX".includes(code) ? "__index__" : "__float__";
    const next = run.special(given, method, [], at) ?? given;
    const isInt = next.kind === "float" && spec.endsWith("d");
    return formatted(run, isInt ? int(Math.trunc(next.value)) : next, spec, at);
  });
  if (values.length)
    raise("TypeError", "not all arguments converted during " + (binary ? "bytes" : "string") + " formatting", at);
  return joined(run, parts);
}
