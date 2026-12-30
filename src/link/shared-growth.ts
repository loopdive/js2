// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A worker can see another worker's writes before V8 refreshes the local
// bounds used by memory.size and bulk operations. Growing by zero observes
// the shared page count and synchronizes this instance without adding pages.
import { WasmEncoder } from "../emit/encoder.js";
import { OP, SECTION, TYPE } from "../emit/opcodes.js";
import { readTypes, readValueType } from "../emit/type-section.js";
import { readSections } from "../emit/wasm-sections.js";
import { codeImmediates, Reader } from "../wasm/code-immediates.js";
import { withCode } from "./compiled-functions.js";

const SIZE = [OP.i32_const, 0, OP.memory_grow, 0];
const INIT = 8,
  COPY = 10,
  FILL = 11;

interface Site {
  readonly at: number;
  readonly bulk: number | undefined;
}

// Check the last byte, so an access ending exactly at 4 GiB still names
// page 65535. The original instruction checks empty and overflowing ranges.
function outsideView(out: WasmEncoder, address: number, length: number) {
  out.byte(OP.local_get);
  out.u32(address);
  out.byte(OP.local_get);
  out.u32(length);
  out.bytes([OP.i32_add, OP.i32_const, 1, OP.i32_sub, OP.i32_const, 16, OP.i32_shr_u, OP.memory_size, 0, OP.i32_ge_u]);
}

function checkRange(out: WasmEncoder, first: number, copy: boolean) {
  // Save the three operands once. They may include calls with side effects.
  for (let i = 2; i >= 0; i--) {
    out.byte(OP.local_set);
    out.u32(first + i);
  }
  outsideView(out, first, first + 2);
  if (copy) {
    outsideView(out, first + 1, first + 2);
    out.byte(OP.i32_or);
  }
  out.bytes([OP.if, 0x40, ...SIZE, OP.drop, OP.end]);
  for (let i = 0; i < 3; i++) {
    out.byte(OP.local_get);
    out.u32(first + i);
  }
}

function rewrite(code: Reader, end: number, sites: Site[], parameters: number) {
  const out = new WasmEncoder();
  const groups = code.u32();
  let first = parameters;
  const start = code.pos;
  for (let i = 0; i < groups; i++) {
    first += code.u32();
    readValueType(code);
  }
  const scratch = sites.some(({ bulk }) => bulk !== undefined);
  out.u32(groups + Number(scratch));
  out.bytes(code.bytes.subarray(start, code.pos));
  if (scratch) out.bytes([3, TYPE.i32]);
  for (const { at, bulk } of sites) {
    out.bytes(code.bytes.subarray(code.pos, at));
    code.pos = at;
    if (bulk === undefined) {
      code.byte();
      code.u32();
      out.bytes(SIZE);
    } else checkRange(out, first, bulk === COPY);
  }
  out.bytes(code.bytes.subarray(code.pos, end));
  return out.finish();
}

function affectedBodies(payload: Uint8Array) {
  const sites = new Map<number, Site[]>();
  codeImmediates(
    payload,
    (at, op, bulk, fn) => {
      if (op !== OP.memory_size && !(op === OP.misc_prefix && (bulk === INIT || bulk === COPY || bulk === FILL)))
        return;
      const body = sites.get(fn);
      if (body) body.push({ at, bulk });
      else sites.set(fn, [{ at, bulk }]);
    },
    false,
  );
  return sites;
}

/** Prepare a validated growable shared wasm32 program once for all its worker instances. */
export function observeSharedGrowth(binary: Uint8Array): Uint8Array {
  const sections = readSections(binary, "WASI worker");
  const content = (id: number) => sections.find((section) => section.id === id)?.content;
  const payload = content(SECTION.code);
  if (!payload) return binary;
  const sites = affectedBodies(payload);
  if (!sites.size) return binary;
  const types = readTypes(content(SECTION.type)!);
  if (!types) throw new Error("Unsupported WASI worker signatures");
  const signatures = new Reader(content(SECTION.function)!);
  const code = new Reader(payload);
  const count = code.u32();
  if (signatures.u32() !== count) throw new Error("Invalid WASI worker function count");
  const bodies = new Map<number, Uint8Array>();
  for (let i = 0; i < count; i++) {
    const signature = types[signatures.u32()]!;
    const size = code.u32();
    const end = code.pos + size;
    const edits = sites.get(i);
    if (edits) bodies.set(i, rewrite(code, end, edits, signature.params.length));
    code.pos = end;
  }
  return withCode(binary, bodies);
}
