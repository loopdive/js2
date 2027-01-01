// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The WASI build uses 32-bit wchar_t and POSIX separators. */
import { FILEUTILS_DATA } from "../../../../stdlib/generated/python-fileutils.js";
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { raise } from "../errors.js";
import type { Evaluator } from "../evaluator.js";
import { bytes, str, tuple, typeName, type Arguments, type Value } from "../values.js";
import { standaloneKernel } from "./standalone-kernel.js";

const engine = standaloneKernel<{
  memory: WebAssembly.Memory;
  reserve(length: number): number;
  release(address: number): void;
  root(address: number, length: number): number;
  normalize(address: number, length: number): number;
}>(FILEUTILS_DATA);

function pathArgument(run: Evaluator, value: Value, name: string, at: Node) {
  const raw = value.kind === "instance" ? value.sequenceValue : value;
  if (raw?.kind === "str" || raw?.kind === "bytes") return raw;
  if (raw?.kind === "dynamic") return refuse("path operations require known text", at);
  const disabled = value.kind === "instance" && value.type.find("__fspath__")?.kind === "none";
  const path = disabled ? undefined : run.special(value, "__fspath__", [], at);
  if (!path)
    return raise("TypeError", `${name}: path should be string, bytes or os.PathLike, not ${typeName(value)}`, at);
  const result = path.kind === "instance" ? path.sequenceValue : path;
  if (result?.kind === "str" || result?.kind === "bytes") return result;
  if (result?.kind === "dynamic") return refuse("__fspath__ must return known text", at);
  return raise(
    "TypeError",
    `expected ${typeName(value)}.__fspath__() to return str or bytes, not ${typeName(path)}`,
    at,
  );
}

export function pathOperation(run: Evaluator, { values, keywords }: Arguments, at: Node, split: boolean): Value {
  const name = split ? "_path_splitroot_ex" : "_path_normpath";
  const key = split ? "p" : "path";
  const count = values.length + keywords.size;
  if (count > 1) return raise("TypeError", `${name}() takes at most 1 argument (${count} given)`, at);
  const arg = values[0] ?? keywords.get(key);
  if (!arg) return raise("TypeError", `${name}() missing required argument '${key}' (pos 1)`, at);
  const path = pathArgument(run, arg, name, at);
  const make = path.kind === "str" ? str : bytes;
  const text = path.value;
  if (text.length > 0x3ffffff) return refuse("path exceeds staged memory limit", at);
  const vm = engine();
  const ptr = vm.reserve(text.length);
  if (!ptr) return refuse("path allocation failed", at);
  try {
    // Explicit lengths preserve embedded NUL. Each raw byte maps to one
    // word, since only ASCII dots and separators have special meaning.
    const data = new Uint32Array(vm.memory.buffer, ptr, text.length);
    let used = 0;
    for (const c of text) data[used++] = c.codePointAt(0)!;
    if (split) {
      const root = vm.root(ptr, used);
      return tuple([make(""), make(text.slice(0, root)), make(text.slice(root))]);
    }
    const size = vm.normalize(ptr, used);
    let result = "";
    for (let i = 0; i < size; i += 4096) result += String.fromCodePoint(...data.subarray(i, Math.min(i + 4096, size)));
    return make(result || ".");
  } finally {
    vm.release(ptr);
  }
}
