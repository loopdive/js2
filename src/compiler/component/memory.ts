// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { WasmEncoder } from "../../emit/encoder.js";
import { SECTION } from "../../emit/opcodes.js";
import { readSections, readU32 } from "../../emit/wasm-sections.js";

/**
 * wit-component adapters import their memory from the main module. Give a memoryless GC
 * program a fresh one in the component copy only. Never borrow the program's own heap.
 */
export function withBoundaryMemory(binary: Uint8Array): Uint8Array {
  const sections = readSections(binary, "component core");
  if (sections.some(({ id }) => id === SECTION.memory))
    throw new Error("Component data requires a memoryless standalone core");
  // The tag section (id 13) also follows memory. Custom sections (id 0) may appear anywhere.
  const after = sections.find(({ id }) => id > SECTION.memory);
  const exports = sections.find(({ id }) => id === SECTION.export);
  if (!after || !exports) throw new Error("Missing component core exports");
  const out = new WasmEncoder();
  out.bytes(binary.subarray(0, after.start));
  out.section(SECTION.memory, (s) => s.bytes([1, 0, 1])); // One unshared memory, initially one page.
  out.bytes(binary.subarray(after.start, exports.start));
  const { content } = exports;
  out.section(SECTION.export, (s) => {
    const { value, next } = readU32(content, 0, "exports");
    s.u32(value + 1);
    s.bytes(content.subarray(next));
    s.name("memory");
    s.bytes([2, 0]); // memory 0
  });
  out.bytes(binary.subarray(content.byteOffset - binary.byteOffset + content.length));
  return out.finish();
}

// All allocations belong to one synchronous call. The module cannot be reentered while
// lifting its result. The next call can reuse the storage after the host copies the result.
// Every allocation is aligned to eight (the largest alignment of any supported type).
export const ARENA = `
(global $next (mut i32) (i32.const 8))
(func $alloc (param $count i32) (param $stride i32) (result i32)
  (local $end i64) (local $pages i32)
  (local.set $end (i64.add (i64.extend_i32_u (global.get $next))
    (i64.mul (i64.extend_i32_u (local.get $count)) (i64.extend_i32_u (local.get $stride)))))
  (if (i64.gt_u (local.get $end) (i64.const 0xfffffff8)) (then unreachable))
  (local.set $pages (i32.wrap_i64 (i64.shr_u (i64.add (local.get $end) (i64.const 65535)) (i64.const 16))))
  (if (i32.gt_u (local.get $pages) (memory.size))
    (then (if (i32.eq (memory.grow (i32.sub (local.get $pages) (memory.size))) (i32.const -1)) (then unreachable))))
  global.get $next
  (global.set $next (i32.and (i32.add (i32.wrap_i64 (local.get $end)) (i32.const 7)) (i32.const -8))))
(func (export "cabi_realloc") (param $old i32) (param $size i32) (param i32) (param $new i32) (result i32)
  (local $p i32)
  (local.set $p (call $alloc (local.get $new) (i32.const 1)))
  (memory.copy (local.get $p) (local.get $old)
    (select (local.get $size) (local.get $new) (i32.lt_u (local.get $size) (local.get $new))))
  local.get $p)
`;
