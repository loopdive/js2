// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Numeric hashes for WASI32. Equal integers, floats and zero-imaginary complex keys agree. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { binary64 } from "./arithmetic.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { NONE, int, typeName, type Value } from "./values.js";

/** Class inspection and hash() share the same mutability and identity rules. */
const unhashable = new Set(["list", "dict", "set", "cell", "bytearray"]);
const hashMethods = new WeakMap<Evaluator, Map<string, Value>>();
export function hashMethod(run: Evaluator, owner: string): Value {
  if (unhashable.has(owner)) return NONE;
  if (owner === "bool") owner = "int";
  let methods = hashMethods.get(run);
  if (!methods) hashMethods.set(run, (methods = new Map()));
  const known = methods.get(owner);
  if (known) return known;
  const method: Value = {
    kind: "builtin",
    name: "__hash__",
    call: ({ values, keywords }, at) => {
      if (values.length !== 1 || keywords.size) return raise("TypeError", "__hash__() takes one argument", at);
      const self = values[0]!;
      if (owner === "object") return run.identities.id(self, at);
      const value = self.kind === "instance" ? (self.scalarValue ?? self) : self;
      if (typeName(value) !== owner && !(owner === "int" && value.kind === "bool"))
        return raise("TypeError", "descriptor '__hash__' requires a '" + owner + "' object", at);
      return numericHash(run, value, at);
    },
  };
  methods.set(owner, method);
  return method;
}

const modulus = (1n << 31n) - 1n;
const finish = (hash: number) => (hash === -1 ? -2 : hash);

function hashReal(n: number, identity: () => number): number {
  if (Number.isNaN(n)) return identity();
  if (!Number.isFinite(n)) return Math.sign(n) * 314159;
  if (Number.isInteger(n)) return finish(Number(BigInt(n) % modulus));
  const [mantissa, exponent] = binary64(Math.abs(n));
  // 2**31 is 1 modulo the hash prime, including for negative powers.
  const shift = ((exponent % 31) + 31) % 31;
  return finish(Math.sign(n) * Number((mantissa << BigInt(shift)) % modulus));
}

export function numericHash(run: Evaluator, value: Value, at: Node): Value {
  const identity = () => {
    const id = run.identities.id(value, at);
    return id.kind === "int" ? id.value : refuse("hash needs a known identity", at);
  };
  if (value.kind === "instance") {
    if (value.type.find("__hash__")?.kind === "none")
      return raise("TypeError", "unhashable type: '" + typeName(value) + "'", at);
    const own = run.special(value, "__hash__", [], at);
    if (own) {
      if (own.kind === "int" || own.kind === "wide" || own.kind === "bool") return numericHash(run, own, at);
      return raise("TypeError", "__hash__ method should return an integer", at);
    }
    if (value.scalarValue) value = value.scalarValue;
    else if (!value.tupleValue && !value.container && !value.type.find("__eq__")) return int(identity());
  }
  switch (value.kind) {
    case "none":
      return int(0xfca86420 | 0);
    case "wide":
      return int(finish(Number(value.value % modulus)));
    case "int":
    case "bool":
    case "float":
      return int(hashReal(Number(value.value), identity));
    case "complex":
      return int(finish((hashReal(value.real, identity) + Math.imul(1000003, hashReal(value.imag, identity))) | 0));
    case "list":
    case "dict":
    case "set":
    case "cell":
    case "bytearray":
      return raise("TypeError", "unhashable type: '" + value.kind + "'", at);
    default:
      return refuse("hash of a " + typeName(value) + " is not supported", at);
  }
}
