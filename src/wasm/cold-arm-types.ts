// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { inspectWasmCode } from "../emit/branch-hints.js";
import { WasmEncoder } from "../emit/encoder.js";
import { Reader } from "./code-immediates.js";

// Retain the exact encoded value types, including nullability and concrete
// heap indices. Appended, non-recursive function types do not shift any index.
function value(r: Reader) {
  const start = r.pos;
  const tag = r.byte();
  if (tag === 0x63 || tag === 0x64) r.sleb();
  return r.bytes.subarray(start, r.pos);
}

function field(r: Reader) {
  value(r);
  r.byte();
}

export interface FunctionFrame {
  signature: number;
  params: number;
  locals: Uint8Array[];
  groups: number;
  first: number;
  start: number;
}

export function armTypes(typeSection: Uint8Array, functionSection: Uint8Array) {
  const types: (Uint8Array[] | undefined)[] = [];
  const parents = new Map<number, number>();
  const finalDescendants = new Map<number, number[]>();
  const r = new Reader(typeSection);
  for (let groups = r.u32(); groups--; ) {
    let count = 1;
    if (r.bytes[r.pos] === 0x4e) {
      r.byte();
      count = r.u32();
    }
    for (let i = 0; i < count; i++) {
      let tag = r.byte();
      const final = tag !== 0x50;
      let parent: number | undefined;
      if (tag === 0x4f || tag === 0x50) {
        const supers = r.u32();
        if (supers > 1) return;
        if (supers) parent = r.u32();
        tag = r.byte();
      }
      if (tag === 0x60) {
        types.push(Array.from({ length: r.u32() }, () => value(r)));
        for (let n = r.u32(); n--; ) value(r);
      } else {
        if (tag === 0x5f) {
          for (let n = r.u32(); n--; ) field(r);
          if (parent !== undefined) {
            if (parent >= types.length) return;
            parents.set(types.length, parent);
            // Bound training cost for very wide hierarchies. Keep a sentinel
            // seventeenth entry so a truncated list is never considered complete.
            while (final && parent !== undefined) {
              let leaves = finalDescendants.get(parent);
              if (!leaves) finalDescendants.set(parent, (leaves = []));
              if (leaves.length <= 16) leaves.push(types.length);
              parent = parents.get(parent);
            }
          }
        } else if (tag === 0x5e) field(r);
        else return;
        types.push(undefined);
      }
    }
  }
  if (r.pos !== typeSection.length) return;
  const f = new Reader(functionSection);
  const indices = Array.from({ length: f.u32() }, () => f.u32());
  return {
    count: types.length,
    finalDescendants,
    frame(j: number, body: Uint8Array, maxLocals = 50000): FunctionFrame | undefined {
      const signature = indices[j]!;
      const args = types[signature];
      if (!args || args.length > maxLocals) return;
      const locals = args.slice();
      const decls = new Reader(body);
      const params = locals.length,
        groups = decls.u32(),
        first = decls.pos;
      for (let n = groups; n--; ) {
        const size = decls.u32(),
          type = value(decls);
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

export function canRewriteCode(parts: readonly { id: number; payload: Uint8Array }[]) {
  return parts.every(({ id, payload }) => {
    if (id !== 0) return true;
    const name = customName(payload);
    if (name !== "name") return name === "producers" || name === "target_features";
    // Added or moved control instructions renumber labels in the name map.
    const r = new Reader(payload);
    r.blob();
    while (r.pos < payload.length) {
      if (r.byte() === 3) return false;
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
