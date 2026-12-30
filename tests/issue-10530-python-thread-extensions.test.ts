// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10530: the same shared env.memory is imported by a reactor and its extensions.
import { expect, it } from "vitest";
import { RunningInterpreter } from "../src/compiler/python-interpreter/instance.js";
import { WasmEncoder } from "../src/emit/encoder.js";
import { interpreterMemory } from "../src/link/shared-snapshot.js";
import { assemble } from "./native-helpers.js";

const STACK = 16 * 1024 * 1024;
const REACTOR = `(module
  (import "env" "memory" (memory 257 260 shared))
  (import "wasi" "thread-spawn" (func (param i32) (result i32)))
  (export "memory" (memory 0))
  (table (export "__indirect_function_table") 1 funcref)
  (data "reactor")
  (func $init (data.drop 0))
  (start $init)
  (func (export "_initialize"))
  (func (export "js2_start") (drop (memory.grow (i32.const 1))))
  (global $next (mut i32) (i32.const ${STACK + 64}))
  (func (export "js2_allocate") (param i32) (result i32)
    (global.get $next)
    (global.set $next (i32.and (i32.add (global.get $next)
      (i32.add (local.get 0) (i32.const 3))) (i32.const -4))))
  (func (export "js2_add_file") (param i32 i32 i32 i32) (result i32) (i32.const 1))
  (func (export "js2_add_initializer") (param i32 i32 i32) (result i32)
    (i32.store offset=${STACK} (i32.shl
      (i32.sub (i32.load8_u offset=7 (local.get 1)) (i32.const 97))
      (i32.const 2)) (local.get 2))
    (i32.const 1))
  (func (export "js2_call") (param i32) (result i32)
    (call_indirect (result i32) (i32.load offset=${STACK} (local.get 0)))))`;

async function library(memory = "1 260 shared") {
  const out = new WasmEncoder();
  out.bytes(
    await assemble(`(module
    (import "env" "memory" (memory ${memory}))
    (import "env" "__indirect_function_table" (table 1 funcref))
    (import "env" "__memory_base" (global $base i32))
    (data $value "A")
    (func $start
      (memory.init $value (global.get $base) (i32.const 0) (i32.const 1))
      (data.drop $value))
    (start $start)
    (func (export "PyInit_a") (result i32)
      (i32.atomic.rmw.add (global.get $base) (i32.const 1)))
    (func (export "PyInit_b") (result i32) (i32.load (global.get $base))))`),
  );
  out.section(0, (s) => {
    s.name("dylink.0");
    s.bytes([1, 4, 4, 2, 0, 0]); // 4 bytes, 4-byte alignment, no table entries
  });
  return out.finish();
}

it("keeps both initializers and does not rerun library startup in another worker", async () => {
  const guest = await RunningInterpreter.open(await assemble(REACTOR));
  guest.start(new Map([["duo.so", await library()]]));
  const binary = guest.stored();
  expect(interpreterMemory(binary)).toMatchObject({ initial: 258, maximum: 260 });
  const saved = (await RunningInterpreter.open(binary)).stored();
  expect(Buffer.compare(binary, saved)).toBe(0);
  const module = new WebAssembly.Module(saved as BufferSource);
  const memory = new WebAssembly.Memory(interpreterMemory(saved)!);
  const open = () =>
    new WebAssembly.Instance(module, {
      env: { memory },
      wasi: { "thread-spawn": () => 1 },
    }).exports.js2_call as (slot: number) => number;
  const parent = open();
  expect(parent(0)).toBe(65);
  const worker = open();
  expect(worker(4)).toBe(66);
  expect(worker(0)).toBe(66);
  expect(parent(4)).toBe(67);
});

it("refuses an extension compiled for private memory in the threaded reactor", async () => {
  const guest = await RunningInterpreter.open(await assemble(REACTOR));
  const wrong = await library("1 260");
  expect(() => guest.start(new Map([["private.so", wrong]]))).toThrow(/shared/i);
});
