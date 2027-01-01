// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python hash() for the pinned WASI32 guest. */
import { HASH_DATA } from "../../../stdlib/generated/python-hash.js";
import { standaloneKernel } from "./standard/standalone-kernel.js";
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { storedHash } from "./dicts.js";
import { rangeKey } from "./ranges.js";
import { binary64 } from "./arithmetic.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { NONE, int, sliceParts, typeName, type Value } from "./values.js";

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
      const value = self.kind === "instance" ? (self.scalarValue ?? self.container ?? self) : self;
      if (typeName(value) !== owner && !(owner === "int" && value.kind === "bool"))
        return raise("TypeError", "descriptor '__hash__' requires a '" + owner + "' object", at);
      return int(pythonHash(run, value, at));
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

const kernel = standaloneKernel<{
  memory: WebAssembly.Memory;
  base(): number;
  sliceHash(): number;
  tupleHash(length: number): number;
  bufferHash(length: number): number;
}>(HASH_DATA);

// Compact Unicode uses a single little-endian width for the whole string.
function compact(text: string) {
  let width = 1;
  for (let i = 0; i < text.length; i++) {
    const point = text.codePointAt(i)!;
    if (point > 65535) {
      width = 4;
      break;
    }
    if (point > 255) width = 2;
  }
  if (width === 1) return Uint8Array.from(text, (c) => c.charCodeAt(0));
  const points = Array.from(text, (c) => c.codePointAt(0)!);
  return width === 2 ? new Uint16Array(points) : new Uint32Array(points);
}

function sequenceHash(
  data: Uint8Array | Uint16Array | Uint32Array | Int32Array,
  kind: "slice" | "tuple" | "buffer" = "buffer",
): number {
  const wasm = kernel(),
    base = wasm.base(),
    mem = wasm.memory;
  const extra = base + data.byteLength - mem.buffer.byteLength;
  if (extra > 0) mem.grow(Math.ceil(extra / 65536));
  new Uint8Array(mem.buffer, base, data.byteLength).set(new Uint8Array(data.buffer));
  if (kind === "slice") return wasm.sliceHash();
  return kind === "tuple" ? wasm.tupleHash(data.length) : wasm.bufferHash(data.byteLength);
}

export function pythonHash(run: Evaluator, value: Value, at: Node): number {
  const identity = () => {
    const id = run.identities.id(value, at);
    return id.kind === "int" ? id.value : refuse("hash needs a known identity", at);
  };
  if (value.kind === "instance") {
    if (value.type.find("__hash__")?.kind === "none")
      return raise("TypeError", "unhashable type: '" + typeName(value) + "'", at);
    const own = run.special(value, "__hash__", [], at);
    if (own) {
      if (own.kind === "int" && (own.value | 0) === own.value) return finish(own.value);
      if (own.kind === "int" || own.kind === "wide" || own.kind === "bool") return pythonHash(run, own, at);
      return raise("TypeError", "__hash__ method should return an integer", at);
    }
    if (value.scalarValue) value = value.scalarValue;
    else if (value.tupleValue) value = value.tupleValue;
    else if (value.container?.kind === "frozenset") value = value.container;
    else if (!value.container && !value.type.find("__eq__")) return identity();
  }
  switch (value.kind) {
    case "str":
    case "bytes":
      return sequenceHash(compact(value.value));
    case "range":
      return pythonHash(run, rangeKey(value, at), at);
    case "tuple":
    case "slice": {
      const items = value.kind === "tuple" ? value.items : sliceParts(value);
      return sequenceHash(
        Int32Array.from(items, (item) => pythonHash(run, item, at)),
        value.kind,
      );
    }
    case "frozenset": {
      // CPython Objects/setobject.c, frozenset_hash_impl, on WASI32.
      // Only occupied slots participate. Reuse user hashes from insertion.
      let bits = Math.imul(value.cells.size + 1, 1927868237);
      for (const name of value.cells.keys()) {
        const h = storedHash(name) ?? pythonHash(run, value.keyOf(name), at);
        bits ^= Math.imul(h ^ 89869747 ^ (h << 16), 3644798167);
      }
      bits ^= (bits >>> 11) ^ (bits >>> 25);
      const result = (Math.imul(bits, 69069) + 907133923) | 0;
      return result === -1 ? 590923713 : result;
    }
    case "class":
    case "function":
      return identity();
    case "none":
      return 0xfca86420 | 0;
    case "wide":
      return finish(Number(value.value % modulus));
    case "int":
    case "bool":
    case "float":
      return hashReal(Number(value.value), identity);
    case "complex":
      return finish((hashReal(value.real, identity) + Math.imul(1000003, hashReal(value.imag, identity))) | 0);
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
