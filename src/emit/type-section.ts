// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { Reader } from "../wasm/code-immediates.js";
import { TYPE } from "./opcodes.js";

/** The encoded value type at the reader: nullability and concrete heap indices stay as they are written. */
export function readValueType(r: Reader): Uint8Array {
  const start = r.pos;
  const tag = r.byte();
  if (tag === TYPE.ref_null || tag === TYPE.ref) r.sleb();
  return r.bytes.subarray(start, r.pos);
}

/** One type of a type section. A type's index is its place among all of them, whatever recursion group it is in. */
export interface EncodedType {
  readonly final: boolean;
  readonly parent: number | undefined;
  readonly form: "func" | "struct" | "array";
  /** The parameters and results of a function type. */
  readonly params: Uint8Array[];
  readonly results: Uint8Array[];
  /** The encoding without what says that the type is final or has a parent. */
  readonly body: Uint8Array;
}

function readFields(r: Reader, count: number): void {
  while (count-- > 0) {
    readValueType(r);
    r.byte();
  }
}

function readType(r: Reader): EncodedType | undefined {
  let tag = r.bytes[r.pos];
  const final = tag !== TYPE.sub;
  let parent: number | undefined;
  if (tag === TYPE.sub || tag === TYPE.sub_final) {
    r.byte();
    const parents = r.u32();
    if (parents > 1) return;
    if (parents) parent = r.u32();
    tag = r.bytes[r.pos];
  }
  const start = r.pos;
  r.byte();
  const values = () => Array.from({ length: r.u32() }, () => readValueType(r));
  const [params, results] = tag === TYPE.func ? [values(), values()] : [[], []];
  if (tag === TYPE.struct) readFields(r, r.u32());
  else if (tag === TYPE.array) readFields(r, 1);
  else if (tag !== TYPE.func) return;
  const form = tag === TYPE.struct ? "struct" : tag === TYPE.array ? "array" : "func";
  return { final, parent, form, params, results, body: r.bytes.subarray(start, r.pos) };
}

/** Every type of the section by index; nothing for a section that holds something else. */
export function readTypes(typeSection: Uint8Array): EncodedType[] | undefined {
  const types: EncodedType[] = [];
  const r = new Reader(typeSection);
  for (let groups = r.u32(); groups--; ) {
    let count = 1;
    if (r.bytes[r.pos] === TYPE.rec) {
      r.byte();
      count = r.u32();
    }
    while (count--) {
      const type = readType(r);
      if (!type || (type.parent ?? -1) >= types.length) return;
      types.push(type);
    }
  }
  return r.pos === typeSection.length ? types : undefined;
}
