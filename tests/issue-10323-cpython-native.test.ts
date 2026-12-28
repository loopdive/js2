// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { WasmEncoder } from "../src/emit/encoder.js";
import { GC, OP, SECTION, TYPE } from "../src/emit/opcodes.js";
import { MODULE_HEADER } from "../src/emit/wasm-sections.js";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { PYTHON_IMPORTS } from "../src/runtime/python-run.js";
import { assemble, nativeProgram } from "./native-helpers.js";

/** Like CPython's calls.s. Types 0 and 2 have identical signatures. Entry 0 is null. */
function referenceTests() {
  const wasm = new WasmEncoder();
  wasm.bytes(MODULE_HEADER);
  wasm.section(SECTION.type, (s) => s.bytes([3, TYPE.func, 0, 0, TYPE.func, 1, TYPE.i32, 0, TYPE.func, 0, 0]));
  wasm.section(SECTION.function, (s) => s.bytes([2, 0, 1]));
  wasm.section(SECTION.table, (s) => s.bytes([1, TYPE.funcref, 0, 3]));
  wasm.section(SECTION.export, (s) => s.bytes([1, 6, ...Buffer.from("_start"), 0, 0]));
  wasm.section(SECTION.element, (s) => s.bytes([1, 0, OP.i32_const, 1, OP.end, 2, 0, 1]));
  const body = new WasmEncoder();
  body.byte(0);
  for (const test of [GC.ref_test, GC.ref_test_null]) {
    for (const slot of [0, 1, 2]) {
      const matches = slot === 1 || (slot === 0 && test === GC.ref_test_null);
      body.bytes([OP.i32_const, slot, OP.table_get, 0, GC.prefix, test]);
      // Clang reserves five bytes for a relocatable type index.
      body.bytes([0x82, 0x80, 0x80, 0x80, 0]);
      body.bytes([OP.i32_const, Number(matches), OP.i32_ne, OP.if, 0x40, OP.unreachable, OP.end]);
    }
  }
  body.byte(OP.end);
  wasm.section(SECTION.code, (s) => {
    const code = body.finish();
    s.byte(2);
    s.u32(code.length);
    s.bytes(code);
    s.bytes([2, 0, OP.end]);
  });
  return wasm.finish();
}

function checkBoth(binary: Uint8Array) {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), PYTHON_IMPORTS);
  (instance.exports._start as CallableFunction)();
  const native = nativeProgram(binary);
  try {
    expect(native.run()).toMatchObject({ status: 0, stderr: "" });
  } finally {
    native.remove();
  }
}

describe("#10323 native CPython dependencies", { timeout: 60_000 }, () => {
  it("tests function signatures without trapping on a mismatch or null", () => checkBoth(referenceTests()));
  it("provides both clocks in milliseconds and unsigned random words", async () => {
    checkBoth(
      await assemble(`(module
      (import "env" "__date_now" (func $date (result f64)))
      (import "env" "__monotonic_now" (func $now (result f64)))
      (import "env" "__random_bits" (func $bits (result f64)))
      (func (export "_start") (local $sample f64)
        (if (f64.lt (call $date) (f64.const 1000000000000)) (then unreachable))
        (if (f64.gt (call $now) (call $now)) (then unreachable))
        (local.set $sample (call $bits))
        (if (f64.ne (local.get $sample) (f64.convert_i32_u (i32.trunc_f64_u (local.get $sample))))
          (then unreachable))))`),
    );
  });
  it("still rejects a different signature or namespace", async () => {
    for (const [module, type] of [
      ["env", "i32"],
      ["other", "f64"],
    ]) {
      const binary = await assemble(
        `(module (import "${module}" "__date_now" (func (result ${type}))) (func (export "_start")))`,
      );
      expect(() => moduleToLlvm(binary)).toThrow("the import " + module + ".__date_now");
    }
  });
});
