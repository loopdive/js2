// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Exact integer functions in math. The general math conversions go through double. */
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { binary64, integerRoot } from "./arithmetic.js";
import { int, tuple, typeName, type Builtin, type Value } from "./values.js";
import { refuse } from "../diagnostics.js";
import type { Call } from "./builtins.js";
import { raise } from "./errors.js";
import { requireIndex } from "./indices.js";
import { calledLater } from "./scalars.js";
import { takes, type Signature } from "./signatures.js";
import { integer } from "./wide-integers.js";

function gcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b];
  return a;
}

function index(run: Evaluator, value: Value, at: Node) {
  return value.kind === "instance" && value.scalarValue?.kind === "int"
    ? value.scalarValue
    : requireIndex(run, value, at);
}

export const isqrt: Signature<Call> = takes(1, (run, [value], at) => {
  const n = index(run, value!, at);
  if (n.kind === "dynamic") return calledLater(run.residual, "int", "isqrt", [n], "math");
  const size = BigInt(n.value);
  if (size < 0n) return raise("ValueError", "isqrt() argument must be nonnegative", at);
  return integer(integerRoot(size));
});

export function common(name: "gcd" | "lcm"): Signature<Call> {
  const multiple = name === "lcm";
  return takes(
    [0, Infinity],
    (run, args, at, keywords) => {
      if (keywords.size) return raise("TypeError", "math." + name + "() takes no keyword arguments", at);
      // PyNumber_Index reads an int subclass directly. Even after gcd reaches 1
      // or lcm reaches 0 the remaining arguments must still be converted in order.
      const values = args.map((value) => index(run, value, at));
      if (values.every((value) => value.kind !== "dynamic"))
        return integer(
          fold(
            values.map((value) => BigInt(value.value)),
            multiple,
          ),
        );

      if (!values.every((value) => value.kind !== "wide"))
        return refuse("runtime math." + name + " with a wide integer is not supported", at);
      return calledLater(run.residual, "int", name, values, "math");
    },
    "**",
  );
}

function fold(values: readonly bigint[], multiple: boolean): bigint {
  let result = multiple ? 1n : 0n;
  for (const n of values) {
    const magnitude = n < 0n ? -n : n;
    if (!multiple) result = gcd(result, magnitude);
    else if (!magnitude || !result) result = 0n;
    else result = (result / gcd(result, magnitude)) * magnitude;
  }
  return result;
}

// Extract the exact integer ratio, including subnormal binary64 values.
function ratio(value: Value, at: Node): Value {
  if (value.kind === "float") {
    const n = value.value;
    if (Number.isNaN(n)) return raise("ValueError", "cannot convert NaN to integer ratio", at);
    if (!Number.isFinite(n)) return raise("OverflowError", "cannot convert Infinity to integer ratio", at);
    const [bits, shift] = binary64(Math.abs(n));
    const numerator = bits << BigInt(Math.max(0, shift));
    const denominator = 1n << BigInt(Math.max(0, -shift));
    const divisor = gcd(numerator, denominator);
    return tuple([integer((n < 0 ? -numerator : numerator) / divisor), integer(denominator / divisor)]);
  }
  if (value.kind === "dynamic" && value.type !== "int")
    return refuse("a runtime " + value.type + " ratio is not supported", at);
  return tuple([value.kind === "bool" ? int(Number(value.value)) : value, int(1)]);
}

export function ratioMethod(run: Evaluator, object: Value): Builtin | undefined {
  const unbound = object === run.builtins.get("int") || object === run.builtins.get("float");
  const type = unbound && object.kind === "builtin" ? object.name : typeName(object);
  if (type !== "float" && type !== "int" && type !== "bool") return;
  return {
    kind: "builtin",
    name: "as_integer_ratio",
    self: unbound ? undefined : object,
    call: ({ values, keywords }, at) => {
      const self = unbound ? values[0] : object;
      if (!self || keywords.size || values.length !== (unbound ? 1 : 0))
        return raise("TypeError", "invalid arguments to as_integer_ratio()", at);
      const value = self.kind === "instance" ? (self.scalarValue ?? self) : self;
      if (typeName(value) !== type && !(type === "int" && typeName(value) === "bool"))
        return raise(
          "TypeError",
          "descriptor 'as_integer_ratio' for '" + type + "' objects doesn't apply to a '" + typeName(self) + "' object",
          at,
        );
      return ratio(value, at);
    },
  };
}
