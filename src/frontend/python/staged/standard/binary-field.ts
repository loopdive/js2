// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A single binary field shared by struct records and native memoryview elements. */
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { asComplex } from "../complex.js";
import type { Evaluator } from "../evaluator.js";
import { indexOf } from "../indices.js";
import { asBytes, fromBytes } from "../integer-bytes.js";
import { isKnownTrue } from "../operators.js";
import { bool, bytes, complex, float, type Value } from "../values.js";
import { integer } from "../wide-integers.js";
import { packFloat, unpackFloat } from "./binary-float.js";
import type { Field } from "./struct-layout.js";

type Fail = (message: string, range?: boolean) => never;
const signed = (code: string) => "bhilqn".includes(code);
function packInteger(value: Value, { code, width }: Field, little: boolean, fail: Fail, at: Node): string {
  if (value.kind === "dynamic") return refuse("struct needs a known integer", at);
  if (value.kind !== "int" && value.kind !== "bool" && value.kind !== "wide")
    return fail("required argument is not an integer");
  const x = BigInt(value.value);
  const mid = 1n << BigInt(8 * width - 1);
  const min = signed(code) || code === "P" ? -mid : 0n;
  const max = (signed(code) ? mid : mid * 2n) - 1n;
  if (x < min || x > max)
    return fail(
      code === "P" ? "int too large to convert" : `'${code}' format requires ${min} <= number <= ${max}`,
      true,
    );
  return asBytes(x, width, little, signed(code) || x < 0n, at);
}

export function packField(run: Evaluator, field: Field, v: Value, little: boolean, at: Node, fail: Fail): string {
  const { code, width } = field;
  if (v.kind === "dynamic") return refuse("struct needs a known value", at);
  if (code === "c")
    return v.kind === "bytes" && v.value.length === 1
      ? v.value
      : fail("char format requires a bytes object of length 1", v.kind === "bytes");
  if (code === "s" || code === "p") {
    if (v.kind !== "bytes" && v.kind !== "bytearray") return fail(`argument for '${code}' must be a bytes object`);
    if (!width) return "";
    const data = v.value.slice(0, width - Number(code === "p"));
    const prefix = code === "p" ? String.fromCharCode(Math.min(255, data.length)) : "";
    return (prefix + data).padEnd(width, "\0");
  }
  if (code === "?") return isKnownTrue(run, v, at) ? "\x01" : "\0";
  if ("FD".includes(code)) {
    const z = asComplex(run, v, at) ?? fail("required argument is not a complex");
    if (z.kind === "later complex") return refuse("struct needs known complex components", at);
    return packFloat(z.real, width / 2, little, at) + packFloat(z.imag, width / 2, little, at);
  }
  if ("efd".includes(code)) {
    const n = run.special(v, "__float__", [], at) ?? indexOf(run, v, at);
    if (n.kind === "dynamic") return refuse("struct needs a known float", at);
    if (n.kind !== "float" && n.kind !== "int" && n.kind !== "bool" && n.kind !== "wide")
      return fail("required argument is not a float");
    const x = Number(n.value);
    if (n.kind === "wide" && !Number.isFinite(x)) return fail("required argument is not a float");
    return packFloat(x, width, little, at);
  }
  return packInteger(indexOf(run, v, at), field, little, fail, at);
}

export function unpackField(data: string, code: string, little: boolean, at: Node): Value {
  if (code === "c" || code === "s") return bytes(data);
  if (code === "p") return bytes(data.slice(1, 1 + data.charCodeAt(0)));
  if (code === "?") return bool(data !== "\0");
  if ("FD".includes(code)) {
    const split = data.length / 2;
    return complex(unpackFloat(data.slice(0, split), little), unpackFloat(data.slice(split), little));
  }
  if ("efd".includes(code)) return float(unpackFloat(data, little));
  return integer(fromBytes(data, little, signed(code), at));
}
