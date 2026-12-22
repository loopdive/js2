// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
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
  const r = new Reader(typeSection);
  for (let groups = r.u32(); groups--; ) {
    let count = 1;
    if (r.bytes[r.pos] === 0x4e) {
      r.byte();
      count = r.u32();
    }
    for (let i = 0; i < count; i++) {
      let tag = r.byte();
      if (tag === 0x4f || tag === 0x50) {
        for (let supers = r.u32(); supers--; ) r.u32();
        tag = r.byte();
      }
      if (tag === 0x60) {
        types.push(Array.from({ length: r.u32() }, () => value(r)));
        for (let n = r.u32(); n--; ) value(r);
      } else {
        if (tag === 0x5f) for (let n = r.u32(); n--; ) field(r);
        else if (tag === 0x5e) field(r);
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
  return parts.every((p) => p.id !== 0 || ["name", "producers", "target_features"].includes(customName(p.payload)));
}
