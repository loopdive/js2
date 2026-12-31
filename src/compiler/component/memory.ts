// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { COMPONENT_ADAPTER, VALUE_BRIDGE_PREFIX } from "../../shared/contracts/value-bridge-abi.js";
import { WasmEncoder } from "../../emit/encoder.js";
import { typeCount } from "../../emit/moved-entries.js";
import { startBody } from "../../emit/join-parts.js";
import { SECTION, TYPE } from "../../emit/opcodes.js";
import { readSections, readU32 } from "../../emit/wasm-sections.js";

export const COMPONENT_START = VALUE_BRIDGE_PREFIX + "start_component";

// A GC core starts before wit-component fills in adapter function references.
// Move its start to the first export when initialization can call those imports.
// Keep these edits confined to the packaged copy of the core.
export function packageCore(binary: Uint8Array, memory: boolean, bind: boolean) {
  if (!memory && !bind) return { binary, start: false };
  const sections = readSections(binary, "component core");
  const start = bind && sections.find((s) => s.id === SECTION.start);
  const out = new WasmEncoder();
  out.bytes(binary.subarray(0, 8));
  let insert = memory;
  let startType = 0;
  let startIndex = 0;
  for (const section of sections) {
    const { id, content } = section;
    if (memory && id === SECTION.memory) throw new Error("Component data requires a memoryless standalone core");
    if (insert && id > SECTION.memory) {
      out.section(SECTION.memory, (s) => s.bytes([1, 0, 1]));
      insert = false;
    }
    if (section === start) continue;
    out.section(id, (s) => {
      // Optimization can leave the old start's () -> () type in a recursive GC
      // group. Export a small wrapper with a standalone signature so the adapter
      // can import it. Append entries to preserve every existing index.
      if (start && (id === SECTION.type || id === SECTION.function || id === SECTION.code)) {
        const { value, next } = readU32(content, 0, "section count");
        s.u32(value + 1);
        s.bytes(content.subarray(next));
        if (id === SECTION.type) {
          startType = typeCount(content);
          s.bytes([TYPE.func, 0, 0]);
        } else if (id === SECTION.function) {
          startIndex += value;
          s.u32(startType);
        } else s.bytes(startBody([readU32(start.content, 0, "start").value]).bytes);
      } else if (id === SECTION.export) {
        const { value, next } = readU32(content, 0, "exports");
        s.u32(value + Number(memory) + Number(!!start));
        s.bytes(content.subarray(next));
        if (memory) {
          s.name("memory");
          s.bytes([2, 0]);
        }
        if (start) {
          s.name(COMPONENT_START);
          s.bytes([0]);
          s.u32(startIndex);
        }
      } else if (id === SECTION.import && bind) {
        // checkImports has restricted the core to adapter functions. Keep the
        // original field names, order and type indices when routing them.
        const { value, next } = readU32(content, 0, "imports");
        startIndex = value;
        s.u32(value);
        let pos = next;
        for (let i = 0; i < value; i++) {
          const mod = readU32(content, pos, "import module");
          const field = mod.next + mod.value;
          const name = readU32(content, field, "import name");
          const kind = name.next + name.value;
          if (content[kind] !== 0) throw new Error("Expected a function import");
          pos = readU32(content, kind + 1, "import type").next;
          s.name(COMPONENT_ADAPTER.module);
          s.bytes(content.subarray(field, pos));
        }
      } else s.bytes(content);
    });
  }
  return { binary: out.finish(), start: !!start };
}

// Scratch allocations belong to the current call. The module cannot be reentered while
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
