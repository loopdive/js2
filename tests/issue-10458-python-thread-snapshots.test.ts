// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10458: the WASI SDK initializes static data once, TLS for each worker and a new stack per instance.
import { expect, it } from "vitest";
import { RunningInterpreter } from "../src/compiler/python-interpreter/instance.js";
import { readCustomSections } from "../src/emit/wasm-sections.js";
import { interpreterMemory } from "../src/link/shared-snapshot.js";
import { withStoredMemory } from "../src/link/stored-memory.js";
import { escapedBytes } from "../src/native/llvm-constants.js";
import { assemble } from "./native-helpers.js";

const STACK = 16 * 1024 * 1024;
const PAGE = 65536;
const GUEST = `(module
  (import "env" "__date_now" (func (result f64)))
  (import "env" "memory" (memory 257 260 shared))
  (import "wasi" "thread-spawn" (func $spawn (param i32) (result i32)))
  (export "memory" (memory 0))
  (data $tls "T")
  (data $static "S")
  (global $local (mut i32) (i32.const 0))
  (func $init
    (global.set $local (i32.const 17))
    (if (i32.eqz (i32.atomic.rmw.cmpxchg (i32.const ${STACK}) (i32.const 0) (i32.const 1)))
      (then (memory.init $static (i32.const ${STACK + 8}) (i32.const 0) (i32.const 1))))
    (data.drop $static))
  (start $init)
  (func (export "_initialize"))
  (func (export "js2_start")
    (drop (memory.grow (i32.const 1)))
    (i32.store (i32.const ${STACK + PAGE}) (i32.const 42))
    (i32.store8 (i32.const ${STACK + 8}) (i32.const 0)))
  (func (export "js2_allocate") (param i32) (result i32) (i32.const ${STACK + 4}))
  (func (export "js2_run") (param i32) (result i32) (call $spawn (local.get 0)))
  (func (export "wasi_thread_start") (param i32 i32)
    (memory.init $tls (local.get 1) (i32.const 0) (i32.const 1))
    (i32.store (local.get 0) (global.get $local)))
  (func (export "unneeded"))) `;

async function save() {
  const guest = await RunningInterpreter.open(await assemble(GUEST));
  guest.start(new Map());
  return guest.stored();
}

function instances(binary: Uint8Array) {
  const mod = new WebAssembly.Module(binary as BufferSource);
  const memory = new WebAssembly.Memory(interpreterMemory(binary)!);
  const open = () =>
    new WebAssembly.Instance(mod, {
      env: { memory, __date_now: () => 0 },
      wasi: { "thread-spawn": () => 2 },
    }).exports;
  return { memory, open };
}

it("restores grown memory in a fresh parent only, preserving SDK initialization and passive TLS", async () => {
  const first = await save();
  const second = (await RunningInterpreter.open(first)).stored();
  expect(Buffer.compare(first, second)).toBe(0);
  expect(interpreterMemory(second)).toMatchObject({ initial: 258, maximum: 260 });
  const { memory, open } = instances(second);
  const parent = open();
  expect(parent.memory).toBe(memory);
  expect(parent.unneeded).toBeUndefined();
  const words = new Int32Array(memory.buffer, STACK);
  expect(words[2]).toBe(0);
  expect(words[PAGE / 4]).toBe(42);
  words[PAGE / 4] = 99;
  words[2] = 123;
  memory.grow(1);
  const worker = open();
  (worker.wasi_thread_start as (word: number, tls: number) => void)(STACK + 12, STACK + 16);
  expect(Array.from(words.slice(2, 5))).toEqual([123, 17, 84]);
  expect(words[PAGE / 4]).toBe(99);
  expect(() => memory.grow(2)).toThrow();
});

it("keeps the guard relative to the memory view and includes changed pages on a second save", async () => {
  const guest = await assemble(GUEST);
  const buffer = new SharedArrayBuffer(258 * PAGE + 4);
  const memory = new Uint8Array(buffer, 4);
  memory[STACK] = 2; // The SDK has already initialized static data.
  const guard = STACK + 4;
  const store = (binary: Uint8Array, view: Uint8Array) =>
    withStoredMemory(binary, view, STACK, (name) => name !== "unneeded", { ...interpreterMemory(binary)!, guard });
  const first = store(guest, memory.subarray(0, 257 * PAGE));
  expect(memory[guard]).toBe(1);
  expect(memory[guard - 4]).toBe(2);
  memory[STACK + PAGE] = 77;
  const changed = store(first, memory);
  expect(interpreterMemory(changed)?.initial).toBe(258);
  const restored = await RunningInterpreter.open(changed);
  expect(Buffer.compare(restored.stored(), changed)).toBe(0);
  const { memory: parent, open } = instances(changed);
  open();
  const live = new Uint8Array(parent.buffer);
  expect(live[STACK + PAGE]).toBe(77);
  live[STACK + PAGE] = 88;
  open();
  expect(live[STACK + PAGE]).toBe(88);
});

it("rejects thread creation during preparation and dynamically linked extensions", async () => {
  const guest = await RunningInterpreter.open(await assemble(GUEST));
  expect(() => guest.start(new Map([["extension", new Uint8Array()]]))).toThrow(/dynamically linked/);
  expect(() => guest.prepare("spawn")).toThrow(/Cannot spawn/);
});

it("rejects a reactor exporting a second memory in place of its shared heap", async () => {
  const other = GUEST.replace('(export "memory" (memory 0))', '(memory 257 260) (export "memory" (memory 1))');
  const binary = await assemble(other);
  await expect(RunningInterpreter.open(binary)).rejects.toThrow(/single shared memory/);
});

it("refuses a reactor whose active data would clobber live state in every worker", async () => {
  const binary = await assemble(GUEST.replace("(data $tls", '(data (i32.const 12) "x") (data $tls'));
  const guest = await RunningInterpreter.open(binary);
  expect(() => guest.stored()).toThrow(/passive data/);
});

it("keeps memory growth caused by allocating the guard and refuses an invalid address", async () => {
  const allocation = `(i32.const ${STACK + 4})`;
  const growing = GUEST.replace(allocation, `(drop (memory.grow (i32.const 1))) (i32.const ${STACK + PAGE})`);
  const runtime = await RunningInterpreter.open(await assemble(growing));
  const once = runtime.stored();
  expect(interpreterMemory(once)?.initial).toBe(258);
  expect(Buffer.compare(once, runtime.stored())).toBe(0);
  const failed = await RunningInterpreter.open(await assemble(GUEST.replace(allocation, "(i32.const 0)")));
  expect(() => failed.stored()).toThrow(/Invalid snapshot guard/);
});

it("checks the saved wrapper before replacing the last function and passive data", async () => {
  const binary = await save();
  const metadata = readCustomSections(binary, "guest").find(({ name }) => name === "js2.shared-snapshot")!;
  // A different, valid function index must not cause another function to become the startup routine.
  metadata.payload[0] = metadata.payload[0]! + 1;
  const runtime = await RunningInterpreter.open(binary);
  expect(() => runtime.stored()).toThrow(/snapshot descriptor/);
});

it("keeps every LLVM data escape unchanged, including embedded zeros and high bytes", () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  const expected = Array.from(bytes, (byte) => "\\" + byte.toString(16).padStart(2, "0")).join("");
  expect(escapedBytes(bytes)).toBe(expected);
  expect(escapedBytes(bytes.subarray(5, 9))).toBe(expected.slice(15, 27));
  expect(escapedBytes(new Uint8Array())).toBe("");
});
