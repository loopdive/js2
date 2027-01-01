// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Resolve inside the same import-free IPv4 namespace as the CPython guest. */
import { RESOLVER_DATA } from "../../../../stdlib/generated/python-resolver.js";
import { standaloneKernel } from "./standalone-kernel.js";
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { raise } from "../errors.js";
import { int, str, tuple, type Arguments, type Value } from "../values.js";

const resolver = standaloneKernel<{
  memory: WebAssembly.Memory;
  storage(): number;
  resolve_address(op: number, family: number, kind: number, protocol: number, flags: number, present: number): number;
}>(RESOLVER_DATA);

// Offsets are checked at build time in scripts/cpython-objects/resolver.c.
// The strings are copied across the boundary. All result fields are reset on every call.
export function resolveAddress({ values, keywords }: Arguments, at: Node): Value {
  const [op, node, service, family, kind, protocol, flags] = values;
  if (
    keywords.size ||
    values.length !== 7 ||
    op?.kind !== "int" ||
    family?.kind !== "int" ||
    kind?.kind !== "int" ||
    protocol?.kind !== "int" ||
    flags?.kind !== "int"
  )
    return refuse("address resolution requires known integer hints", at);
  const kernel = resolver();
  const base = kernel.storage();
  const input = new Uint8Array(kernel.memory.buffer, base, 1280);
  function put(value: Value, start: number, limit: number): boolean {
    if (value.kind === "none") return false;
    if (value.kind !== "str") return refuse("address resolution requires known text", at);
    if (value.value.includes("\0")) return raise("TypeError", "embedded null character", at);
    const data = new TextEncoder().encode(value.value);
    if (data.length >= limit) return refuse("address exceeds the guest resolver buffer", at);
    input.set(data, start);
    input[start + data.length] = 0;
    return true;
  }
  const present = Number(put(node!, 0, 1024)) | (Number(put(service!, 1024, 256)) << 1);
  const code = kernel.resolve_address(op.value, family.value, kind.value, protocol.value, flags.value, present);
  const output = new Uint8Array(kernel.memory.buffer, base + 1280, 304);
  function text(start: number) {
    return str(new TextDecoder().decode(output.subarray(start, output.indexOf(0, start))));
  }
  const numbers = new Int32Array(kernel.memory.buffer, base + 1584, 4);
  return tuple([int(code), text(0), text(256), text(288), ...Array.from(numbers, (n) => int(n))]);
}
