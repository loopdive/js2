// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython binary-to-ASCII codecs on known buffers. The kernel owns its input, output and scratch storage. */
import { BINASCII_DATA } from "../../../../stdlib/generated/python-binascii.js";
import { standaloneKernel } from "./standalone-kernel.js";
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { readBuffer } from "../byte-codecs.js";
import { byteWidth } from "../byte-methods.js";
import { raise, Raised } from "../errors.js";
import type { Evaluator } from "../evaluator.js";
import { indexOf } from "../indices.js";
import { isKnownTrue, lengthOf } from "../operators.js";
import { bytes, int, str, typeName, type Value, type Arguments } from "../values.js";

export const BINASCII = `
import _staged

class Error(ValueError): pass
class Incomplete(Exception): pass
_omitted = object()

def _run(op, data, a=False, b=False, c=False):
    result = _staged.binascii(op,data,a,b,c)
    if isinstance(result, str):
        raise Error(result)
    return result

def unhexlify(hexstr, /): return _run(0,hexstr)
def a2b_hex(hexstr, /): return _run(0,hexstr)
def hexlify(data, sep=_omitted, bytes_per_sep=1):
    return _run(1,data,bytes_per_sep,sep,sep is _omitted)
def b2a_hex(data, sep=_omitted, bytes_per_sep=1):
    return _run(1,data,bytes_per_sep,sep,sep is _omitted)
def a2b_base64(data, /, *, strict_mode=False): return _run(2,data,strict_mode)
def b2a_base64(data, /, *, newline=True): return _run(3,data,newline)
def a2b_uu(data, /): return _run(4,data)
def b2a_uu(data, /, *, backtick=False): return _run(5,data,backtick)
def a2b_qp(data, header=False): return _run(6,data,header)
def b2a_qp(data, quotetabs=False, istext=True, header=False):
    return _run(7,data,quotetabs,istext,header)
def crc_hqx(data, crc, /): return _run(8,data,crc)
def crc32(data, crc=0, /): return _run(9,data,crc)
`;

interface Kernel {
  readonly memory: WebAssembly.Memory;
  reserve(n: number): number;
  apply(op: number, a: number, b: number, c: number): number;
  bytes(): number;
  length(): number;
  number(): number;
  reset(): void;
}
const kernel = standaloneKernel<Kernel>(BINASCII_DATA);

function input(run: Evaluator, value: Value, ascii: boolean, at: Node): string {
  if (!ascii) return readBuffer(run, value, at);
  const scalar = value.kind === "instance" ? value.scalarValue : value;
  if (scalar?.kind === "str") {
    if (/[\x80-\uffff]/.test(scalar.value))
      return raise("ValueError", "string argument should contain only ASCII characters", at);
    return scalar.value;
  }
  try {
    return readBuffer(run, value, at);
  } catch (error) {
    if (!(error instanceof Raised)) throw error;
    return raise("TypeError", `argument should be bytes, buffer or ASCII string, not '${typeName(value)}'`, at);
  }
}

function initial(run: Evaluator, v: Value, at: Node): number {
  const x = indexOf(run, v, at);
  if (x.kind === "wide") return Number(BigInt.asUintN(32, x.value));
  if (x.kind === "dynamic") return refuse("a checksum requires a known starting value", at);
  if (x.kind === "int" || x.kind === "bool") return Number(x.value) >>> 0;
  return raise("TypeError", `'${typeName(v)}' object cannot be interpreted as an integer`, at);
}

function separator(run: Evaluator, value: Value, at: Node): [number, number] {
  const sep = value.kind === "instance" ? (value.scalarValue ?? value) : value;
  const n = lengthOf(run, sep, at);
  if (n.kind !== "int") return refuse("a separator requires a known length", at);
  if (n.value !== 1) return raise("ValueError", "sep must be length 1.", at);
  if (sep.kind !== "str" && sep.kind !== "bytes") return raise("TypeError", "sep must be str or bytes.", at);
  const ch = sep.value.codePointAt(0)!;
  return [ch, sep.kind === "bytes" ? 0 : ch <= 255 ? 1 : 2];
}

export function binascii(run: Evaluator, { values, keywords }: Arguments, at: Node): Value {
  const [opcode, data, x, y, z] = values;
  if (values.length !== 5 || keywords.size || opcode?.kind !== "int" || opcode.value < 0 || opcode.value > 9)
    return refuse("invalid binary codec arguments", at);
  const op = opcode.value;
  const text = input(run, data!, op < 8 && !(op & 1), at);
  let a = 0,
    b = 0,
    c = 0;
  if (op === 1) {
    a = byteWidth(run, x!, at, true);
    if (isKnownTrue(run, z!, at)) b = -1;
    else [b, c] = separator(run, y!, at);
  } else if (op >= 8) a = initial(run, x!, at);
  else {
    a = Number(isKnownTrue(run, x!, at));
    b = Number(isKnownTrue(run, y!, at));
    c = Number(isKnownTrue(run, z!, at));
  }
  const vm = kernel();
  const ptr = vm.reserve(text.length);
  if (!ptr) return refuse("binary codec exceeds the staged memory limit", at);
  try {
    const source = new Uint8Array(vm.memory.buffer, ptr, text.length);
    for (let i = 0; i < text.length; i++) source[i] = text.charCodeAt(i);
    const status = vm.apply(op, a, b, c);
    if (status === 0 && op >= 8) return int(vm.number() >>> 0);
    const result = new Uint8Array(vm.memory.buffer, vm.bytes(), vm.length());
    let out = "";
    for (let i = 0; i < result.length; i += 8192) out += String.fromCharCode(...result.subarray(i, i + 8192));
    switch (status) {
      case 0:
        return bytes(out);
      case 1:
        return str(out);
      case 2:
        return raise("ValueError", out, at);
      case 3:
        return raise("TypeError", out, at);
      default:
        return refuse("binary codec allocation failed", at);
    }
  } finally {
    vm.reset();
  }
}
