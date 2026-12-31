// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Two's complement byte conversions on the exact integer, including the sign bit. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { immutableBytes } from "./buffers.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { indexOf, ssize } from "./indices.js";
import { isKnownTrue } from "./operators.js";
import { type Arguments, bool, type Builtin, bytes, int, typeName, type Value } from "./values.js";
import { integer, MAX_BITS } from "./wide-integers.js";

function byteCount(run: Evaluator, length: Value, at: Node): number {
  const size = indexOf(run, length, at);
  if (size.kind === "dynamic") return refuse("to_bytes needs a known length", at);
  if (size.kind !== "int" && size.kind !== "bool" && size.kind !== "wide")
    return raise("TypeError", `'${typeName(size)}' object cannot be interpreted as an integer`, at);
  const n = ssize(Number(size.value), at);
  if (n < 0) return raise("ValueError", "length argument must be non-negative", at);
  if (n * 8 > MAX_BITS) return refuse("too many bytes to evaluate", at);
  return n;
}

export function asBytes(n: bigint, width: number, little: boolean, signed: boolean, at: Node): string {
  if (n < 0n && !signed) return raise("OverflowError", "can't convert negative int to unsigned", at);
  const bits = width * 8;
  if ((signed ? BigInt.asIntN(bits, n) : BigInt.asUintN(bits, n)) !== n)
    return raise("OverflowError", "int too big to convert", at);
  const hex = BigInt.asUintN(bits, n)
    .toString(16)
    .padStart(width * 2, "0");
  let result = "";
  for (let i = 0; i < width; i++) {
    const start = 2 * (little ? width - i - 1 : i);
    result += String.fromCharCode(parseInt(hex.slice(start, start + 2), 16));
  }
  return result;
}

export function fromBytes(data: string, little: boolean, signed: boolean, at: Node): bigint {
  if (data.length * 8 > MAX_BITS) return refuse("too many bytes to evaluate", at);
  if (!data) return 0n;
  let hex = "0x";
  for (let i = 0; i < data.length; i++)
    hex += data
      .charCodeAt(little ? data.length - i - 1 : i)
      .toString(16)
      .padStart(2, "0");
  return signed ? BigInt.asIntN(data.length * 8, BigInt(hex)) : BigInt(hex);
}

function options({ values, keywords }: Arguments, first: string, at: Node) {
  const names = [first, "byteorder", "signed"];
  if (values.length > 2) return raise("TypeError", "expected at most 2 positional arguments", at);
  for (const name of keywords.keys()) {
    const i = names.indexOf(name);
    if (i < 0 || i < values.length) return raise("TypeError", `invalid or duplicate argument '${name}'`, at);
  }
  const order = values[1] ?? keywords.get("byteorder");
  if (order && order.kind !== "str") return raise("TypeError", "byteorder must be str", at);
  if (order && order.value !== "big" && order.value !== "little")
    return raise("ValueError", "byteorder must be either 'little' or 'big'", at);
  return { arg: values[0] ?? keywords.get(first), little: order?.value === "little", flag: keywords.get("signed") };
}

export function integerBytes(run: Evaluator, self: Value, name: string): Builtin | undefined {
  const unbound = self.kind === "builtin";
  const type = unbound ? self.name : typeName(self);
  if (type !== "int" && type !== "bool") return;
  if (name === "from_bytes")
    return {
      kind: "builtin",
      name,
      self: run.builtins.get(type),
      call: (args, at) => {
        const { arg, little, flag } = options(args, "bytes", at);
        if (!arg) return raise("TypeError", "missing required argument 'bytes' (pos 1)", at);
        const signed = !!flag && isKnownTrue(run, flag, at);
        const result = fromBytes(immutableBytes(run, arg, at).value, little, signed, at);
        return type === "bool" ? bool(result !== 0n) : integer(result);
      },
    };
  return {
    kind: "builtin",
    name,
    self: unbound ? undefined : self,
    call: ({ values, keywords }, at) => {
      const value = unbound ? values[0] : self;
      if (value?.kind === "dynamic") return refuse("to_bytes needs a known integer", at);
      if (value?.kind !== "int" && value?.kind !== "bool" && value?.kind !== "wide")
        return raise("TypeError", "to_bytes requires an integer", at);
      const { arg, little, flag } = options({ values: unbound ? values.slice(1) : values, keywords }, "length", at);
      return bytes(
        asBytes(
          BigInt(value.value),
          byteCount(run, arg ?? int(1), at),
          little,
          !!flag && isKnownTrue(run, flag, at),
          at,
        ),
      );
    },
  };
}
