// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { inspectWasmCode } from "./branch-hints.js";
import { WasmEncoder } from "./encoder.js";
import { Reader } from "../wasm/code-immediates.js";
import { readTypes, readValueType } from "./type-section.js";

export interface FunctionFrame {
  signature: number;
  params: number;
  locals: Uint8Array[];
  groups: number;
  first: number;
  start: number;
}

export function armTypes(typeSection: Uint8Array, functionSection: Uint8Array) {
  const types = readTypes(typeSection);
  if (!types) return;
  const finalDescendants = new Map<number, number[]>();
  types.forEach(({ final, form, parent }, index) => {
    // Bound training cost for very wide hierarchies. Keep a sentinel
    // seventeenth entry so a truncated list is never considered complete.
    for (let at = form === "struct" && final ? parent : undefined; at !== undefined; at = types[at]!.parent) {
      let leaves = finalDescendants.get(at);
      if (!leaves) finalDescendants.set(at, (leaves = []));
      if (leaves.length <= 16) leaves.push(index);
    }
  });
  const f = new Reader(functionSection);
  const indices = Array.from({ length: f.u32() }, () => f.u32());
  return {
    count: types.length,
    finalDescendants,
    frame(j: number, body: Uint8Array, maxLocals = 50000): FunctionFrame | undefined {
      const signature = indices[j]!;
      const called = types[signature];
      if (called?.form !== "func" || called.params.length > maxLocals) return;
      const locals = called.params.slice();
      const decls = new Reader(body);
      const params = locals.length,
        groups = decls.u32(),
        first = decls.pos;
      for (let n = groups; n--; ) {
        const size = decls.u32(),
          type = readValueType(decls);
        if (locals.length + size > maxLocals) return;
        for (let i = 0; i < size; i++) locals.push(type);
      }
      return { signature, params, locals, groups, first, start: decls.pos };
    },
  };
}

export function customName(payload: Uint8Array) {
  return new TextDecoder().decode(new Reader(payload).blob());
}

export function canRewriteCode(parts: readonly { id: number; payload: Uint8Array }[], renumberLocals = false) {
  return parts.every(({ id, payload }) => {
    if (id !== 0) return true;
    const name = customName(payload);
    if (name !== "name") return name === "producers" || name === "target_features";
    // Added or moved control instructions renumber labels in the name map.
    const r = new Reader(payload);
    r.blob();
    while (r.pos < payload.length) {
      const subsection = r.byte();
      if (subsection === 3 || (renumberLocals && subsection === 2)) return false;
      r.blob();
    }
    return true;
  });
}

export function rewriteBodies(
  binary: Uint8Array,
  code: ReturnType<typeof inspectWasmCode>,
  replacements: ReadonlyMap<number, Uint8Array>,
) {
  if (!replacements.size) return binary;
  const out = new WasmEncoder();
  out.bytes(binary.subarray(0, 8));
  for (const { id, payload } of code.parts)
    out.section(id, (s) => {
      if (id !== 10) return s.bytes(payload);
      s.vector(code.functions, ({ j, body }) => {
        const bytes = replacements.get(j) ?? body;
        s.u32(bytes.length);
        s.bytes(bytes);
      });
    });
  const result = out.finish();
  return WebAssembly.validate(result as BufferSource) ? result : binary;
}
