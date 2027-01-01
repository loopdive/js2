// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Scalar records in CPython's marshal stream. The reader consumes exactly one record. */
import { MARSHAL_DATA } from "../../../../stdlib/generated/python-marshal.js";
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { raise } from "../errors.js";
import type { Evaluator } from "../evaluator.js";
import { cInteger } from "../indices.js";
import { truth } from "../operators.js";
import { fromBytes } from "../integer-bytes.js";
import { integer } from "../wide-integers.js";
import {
  type Builtin,
  Cells,
  ModuleObject,
  NONE,
  bool,
  bytes,
  complex,
  float,
  int,
  typeName,
  isSame,
  type Value,
} from "../values.js";
import { standaloneKernel } from "./standalone-kernel.js";
import { packFloat, unpackFloat } from "./binary-float.js";

const kernel = standaloneKernel<{
  memory: WebAssembly.Memory;
  singletonTag(id: number): number;
  singleton(tag: number): number;
  writeLong(n: number): number;
  readLong(): number;
}>(MARSHAL_DATA);
const REF = 0x80;

function word(n: number) {
  const wasm = kernel();
  return String.fromCharCode(...new Uint8Array(wasm.memory.buffer, wasm.writeLong(n), 4));
}

function encode(singletons: readonly Value[], v: Value, version: number, at: Node): string {
  const id = singletons.findIndex((item) => isSame(v, item)) + 1;
  if (id) return String.fromCharCode(kernel().singletonTag(id));
  const tag = (c: string) => String.fromCharCode(c.charCodeAt(0) | (version >= 3 ? REF : 0));
  switch (v.kind) {
    case "wide":
    case "int": {
      if (v.value >= -2147483648 && v.value <= 2147483647) return tag("i") + word(Number(v.value));
      let n = BigInt(v.value);
      const sign = n < 0n ? -1 : 1;
      if (sign < 0) n = -n;
      let digits = "";
      while (n) {
        digits += String.fromCharCode(Number(n & 255n), Number((n >> 8n) & 127n));
        n >>= 15n;
      }
      return tag("l") + word((sign * digits.length) / 2) + digits;
    }
    case "bytes":
      return tag("s") + word(v.value.length) + v.value;
    case "float":
    case "complex":
      if (version < 2) return refuse("legacy text marshal floats are not supported", at);
      return v.kind === "complex"
        ? tag("y") + packFloat(v.real, 8, true, at) + packFloat(v.imag, 8, true, at)
        : tag("g") + packFloat(v.value, 8, true, at);
    default:
      return refuse("marshal of " + typeName(v) + " is not supported", at);
  }
}

function decode(run: Evaluator, singletons: readonly Value[], input: Value, stream: boolean, at: Node): Value {
  const source = input.kind === "bytes" || input.kind === "bytearray" ? input.value : undefined;
  if (!stream && source === undefined) return refuse("marshal.loads needs a known bytes buffer", at);
  let offset = 0;
  function read(size: number) {
    let data: string;
    if (stream) {
      const part = run.callMethod(input, "read", [int(size)], at);
      if (part.kind !== "bytes") return raise("TypeError", "file.read() returned not bytes but " + typeName(part), at);
      data = part.value;
    } else {
      data = source!.slice(offset, offset + size);
    }
    if (data.length !== size)
      return raise("EOFError", offset ? "marshal data too short" : "EOF read where object expected", at);
    offset += size;
    return data;
  }
  function long() {
    const data = read(4);
    const wasm = kernel();
    const buf = new Uint8Array(wasm.memory.buffer, wasm.writeLong(0), 4);
    for (let i = 0; i < 4; i++) buf[i] = data.charCodeAt(i);
    return wasm.readLong();
  }
  const code = read(1).charCodeAt(0);
  const id = kernel().singleton(code);
  if (id) return singletons[id - 1]!;
  switch (String.fromCharCode(code & ~REF)) {
    case "I":
      return integer(fromBytes(read(8), true, true, at));
    case "i":
      return int(long());
    case "l": {
      const count = long();
      const size = Math.abs(count);
      if (size > 0x3fffffff) return raise("ValueError", "bad marshal data (long size out of range)", at);
      const data = read(size * 2);
      let n = 0n;
      for (let i = size - 1; i >= 0; i--) {
        const digit = data.charCodeAt(i * 2) + 256 * data.charCodeAt(i * 2 + 1);
        if (digit >= 32768) return raise("ValueError", "bad marshal data (digit out of range in long)", at);
        if (!digit && i === size - 1) return raise("ValueError", "bad marshal data (unnormalized long data)", at);
        n = (n << 15n) + BigInt(digit);
      }
      return integer(count < 0 ? -n : n);
    }
    case "s": {
      const n = long();
      if (n < 0) return raise("ValueError", "bad marshal data (bytes object size out of range)", at);
      return bytes(read(n));
    }
    case "g":
      return float(unpackFloat(read(8), true));
    case "y":
      return complex(unpackFloat(read(8), true), unpackFloat(read(8), true));
    default:
      return refuse("unsupported marshal record", at);
  }
}

export function marshalModule(run: Evaluator): ModuleObject {
  const cells = new Cells([["version", int(5)]]);
  // One-based handles in the order of the C kernel's Singleton enumeration.
  const singletons = [NONE, bool(false), bool(true), run.builtins.get("StopIteration")!, run.builtins.get("Ellipsis")!];
  for (const name of ["dump", "dumps", "load", "loads"]) {
    const stream = !name.endsWith("s");
    const writing = name.startsWith("dump");
    const required = writing && stream ? 2 : 1;
    const fn: Builtin = {
      kind: "builtin",
      name,
      call: ({ values, keywords }, at) => {
        if (
          values.length < required ||
          values.length > required + Number(writing) ||
          [...keywords.keys()].some((k) => k !== "allow_code")
        )
          return raise("TypeError", "invalid arguments to marshal." + name, at);
        const allow = keywords.get("allow_code");
        if (allow) truth(run, allow, at);
        const value = values[0]!;
        if (!writing) return decode(run, singletons, value, stream, at);
        const version = values[required];
        const data = bytes(encode(singletons, value, version ? cInteger(run, version, at) : 5, at));
        return stream ? run.callMethod(values[1]!, "write", [data], at) : data;
      },
    };
    cells.set(name, fn);
  }
  return new ModuleObject("marshal", cells, "library");
}
