// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython's SRE bytecode is produced by Lib/re/_compiler.py, including the character sets. */
import { SRE_DATA } from "../../../../stdlib/generated/python-sre.js";
import { standaloneKernel } from "./standalone-kernel.js";
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { raise } from "../errors.js";
import { bool, int, NONE, tuple, type Value, type Arguments } from "../values.js";

interface Engine {
  memory: WebAssembly.Memory;
  lower(code: number): number;
  iscased(code: number): number;
  reserve(words: number): number;
  release(block: number): void;
  validate(code: number, size: number, groups: number): number;
  run(
    code: number,
    size: number,
    groups: number,
    text: number,
    pos: number,
    end: number,
    mode: number,
    advance: number,
    out: number,
  ): number;
}
const engine = standaloneKernel<Engine>(SRE_DATA);

function integer(v: Value | undefined, at: Node): number {
  if (v?.kind === "instance") v = v.scalarValue;
  return v?.kind === "int" ? v.value : refuse("the regular expression requires known integers", at);
}

type Subject = Extract<Value, { kind: "str" | "bytes" }>;
interface Workspace {
  ptr: number;
  size: number;
  input: number;
}

function prepare(vm: Engine, words: number, offset: number, text: string, at: Node): Workspace {
  const ptr = vm.reserve(words);
  if (!ptr) return refuse("regular expression allocation failed", at);
  const input = ptr + 4 * offset;
  const data = new Uint32Array(vm.memory.buffer, input, text.length);
  let size = 0;
  for (const ch of text) data[size++] = ch.codePointAt(0)!;
  return { ptr, input, size };
}

// A scanner advances over the same immutable subject. Keep at most one
// 16 MiB block across calls. Only offsets survive Wasm memory growth.
// Code and captures are overwritten on every call, including nested searches.
let cached: (Workspace & { source: WeakRef<Subject>; offset: number; words: number }) | undefined;

function workspace(vm: Engine, words: number, offset: number, source: Subject | typeof NONE, at: Node): Workspace {
  const text = source.kind === "none" ? "" : source.value;
  if (text.length < 256) return prepare(vm, words, offset, text, at);
  if (cached) {
    if (cached.source.deref() === source && cached.offset === offset && cached.words === words) return cached;
    vm.release(cached.ptr);
    cached = undefined;
  }
  const block = prepare(vm, words, offset, text, at);
  if (source.kind === "none" || words > 4 * 1024 * 1024) return block;
  cached = { ...block, source: new WeakRef(source), offset, words };
  return cached;
}

// All offsets and lengths crossing this boundary are in UCS4 words except pointers.
export function execute({ values: [program, count, source, start, stop, operation, advance] }: Arguments, at: Node) {
  if (
    program?.kind !== "tuple" ||
    !source ||
    (source.kind !== "none" && source.kind !== "str" && source.kind !== "bytes")
  )
    return refuse("a regular expression needs known code and text", at);
  const groups = integer(count, at),
    code = program.items;
  const text = source.kind === "none" ? "" : source.value;
  const words = code.length + text.length + 3 + 2 * groups;
  if (groups < 0 || groups > 268435455 || words > 0x3ffffff)
    return refuse("regular expression exceeds the staged memory limit", at);
  const vm = engine();
  const block = workspace(vm, words, code.length, source, at);
  const { ptr, input, size } = block;
  try {
    const data = new Uint32Array(vm.memory.buffer, ptr, words);
    for (let i = 0; i < code.length; i++) {
      const word = integer(code[i], at);
      if (word < 0 || word > 0xffffffff)
        return raise("OverflowError", "regular expression code size limit exceeded", at);
      data[i] = word;
    }
    if (source.kind === "none") {
      if (vm.validate(ptr, code.length, groups)) return raise("RuntimeError", "invalid SRE code", at);
      return undefined;
    }
    const clamp = (n: number) => Math.min(size, Math.max(0, n));
    const out = input + 4 * size;
    const status = vm.run(
      ptr,
      code.length,
      groups,
      input,
      clamp(integer(start, at)),
      clamp(integer(stop, at)),
      integer(operation, at),
      integer(advance, at),
      out,
    );
    if (status < 0)
      return refuse(
        status === -10 ? "regular expression work limit exceeded" : "regular expression engine error " + status,
        at,
      );
    if (!status) return undefined;
    const spans = new Int32Array(vm.memory.buffer, out, 3 + 2 * groups);
    const pairs = [];
    for (let i = 1; i < spans.length; i += 2) pairs.push(tuple([int(spans[i]!), int(spans[i + 1]!)]));
    return { start: spans[1]!, end: spans[2]!, result: tuple([spans[0] === -1 ? NONE : int(spans[0]!), tuple(pairs)]) };
  } finally {
    if (block !== cached) vm.release(ptr);
  }
}
export const SRE_CALLS = {
  sre_execute: (args: Arguments, at: Node) => execute(args, at)?.result ?? NONE,
  sre_text: ({ values: [v] }: Arguments) => (v?.kind === "instance" ? (v.sequenceValue ?? v) : v!),
  sre_lower: ({ values: [v] }: Arguments, at: Node) => int(engine().lower(integer(v, at)) >>> 0),
  sre_iscased: ({ values: [v] }: Arguments, at: Node) => bool(!!engine().iscased(integer(v, at))),
};
