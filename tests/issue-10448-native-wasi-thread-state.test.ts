// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10448: a WASI worker sees the same memory but a fresh instance, including its stack pointer.
import { expect, it } from "vitest";
import { nativeSources, type ProgramMain } from "../src/native/build-executable.js";
import { assemble, nativeProgram } from "./native-helpers.js";

const MEMORY = '(import "env" "memory" (memory 1 1 shared))';
const WORKER = `(module
  ${MEMORY}
  (global $sp (mut i32) (i32.const 36))
  (func $init (global.set $sp (i32.add (global.get $sp) (i32.const 1))))
  (start $init)
  (data $token "!")
  (func (export "wasi_thread_start") (param $id i32) (param $at i32)
    (memory.init $token (local.get $at) (i32.const 0) (i32.const 1))
    (data.drop $token)
    (i32.store8 offset=1 (local.get $at) (global.get $sp))
    (global.set $sp (local.get $id)))
  (func (export "stack") (result i32) (global.get $sp))
  (func (export "word") (result i32) (i32.load (i32.const 0)))
  (func (export "wait") (param i32) (result i32)
    (memory.atomic.wait32 (i32.const 4) (local.get 0) (i64.const 0)))
  (func (export "notify") (result i32)
    (memory.atomic.notify (i32.const 4) (i32.const 0))))`;

const MAIN: ProgramMain = {
  entries: { names: ["wasi_thread_start", "stack", "word", "wait", "notify"] },
  text: String.raw`
#include <pthread.h>
#include <stdio.h>
void js2_wasi_thread_start(u32, u32);
u32 js2_stack(void), js2_word(void), js2_wait(u32), js2_notify(void);
static void *task(void *result) {
  js2_initialize();
  js2_wasi_thread_start(9, 2);
  *(u32 *)result = js2_stack();
  return NULL;
}
int main(int argc, char **argv) {
  js2_prepare(argc, argv);
  js2_wasi_thread_start(7, 0);
  pthread_t id;
  u32 child;
  if (pthread_create(&id, NULL, task, &child) || pthread_join(id, NULL)) return 1;
  printf("%u %u %u %u %u %u\n", js2_stack(), child, js2_word(), js2_wait(1), js2_wait(0), js2_notify());
  return 0;
}`,
};

const posix = it.skipIf(process.platform === "win32");

function run(binary: Uint8Array, main?: ProgramMain) {
  const program = nativeProgram(binary, { optimize: true }, main);
  try {
    return program.run();
  } finally {
    program.remove();
  }
}

posix(
  "keeps the WASI stack and segment drops local to each native thread",
  async () => {
    const binary = await assemble(WORKER);
    const module = new WebAssembly.Module(binary as BufferSource);
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    const instance = () =>
      new WebAssembly.Instance(module, { env: { memory } }).exports as {
        wasi_thread_start(id: number, at: number): void;
        stack(): number;
        word(): number;
        wait(expected: number): number;
        notify(): number;
      };
    const parent = instance();
    parent.wasi_thread_start(7, 0);
    const child = instance();
    child.wasi_thread_start(9, 2);
    const expected = [parent.stack(), child.stack(), parent.word(), parent.wait(1), parent.wait(0), parent.notify()];
    expect(expected).toEqual([7, 9, 0x25212521, 1, 2, 0]);

    const { status, stderr, stdout } = run(binary, MAIN);
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    expect(stdout.toString().trim()).toBe(expected.join(" "));
  },
  60_000,
);

it("links direct waits separately from JS shared buffers and the WASI thread entry", async () => {
  const binary = await assemble(WORKER);
  const sources = nativeSources(binary, "aarch64-linux-gnu", { ...MAIN, entries: { names: ["wait", "notify"] } });
  expect(sources["shared-bytes.ll"]).toBeUndefined();
  expect(sources["runtime.c"]).not.toContain("shared_reserve");
  expect(sources["runtime.c"]).toContain("u32 js2_atomic_wait(");
  expect(sources["runtime.c"]).toContain("u32 js2_atomic_notify(");
  expect(sources["program.ll"]).not.toContain("thread_local");
  expect(() => nativeSources(binary, "x86_64-pc-windows-msvc", MAIN)).toThrow(/Windows/);
});

it("refuses shared C aliases or private memories on the worker entry", async () => {
  const binary = await assemble(WORKER);
  const entries = { ...MAIN.entries, thrown: "error" };
  expect(() => nativeSources(binary, "aarch64-linux-gnu", { ...MAIN, entries })).toThrow(/exception variable/);
  const mixed = await assemble(WORKER.replace(MEMORY, `${MEMORY} (memory 1)`));
  expect(() => nativeSources(mixed, "aarch64-linux-gnu", MAIN)).toThrow(/private memories/);
});

posix.each([
  ["(memory 1)", "(memory.atomic.wait32 (i32.const 0) (i32.const 1) (i64.const 0))", "atomic wait on unshared memory"],
  [MEMORY, "(memory.atomic.notify (i32.const 65536) (i32.const 0))", "memory access out of bounds"],
  [MEMORY, "(memory.atomic.notify (i32.const 65536) (i32.const 1))", "memory access out of bounds"],
])(
  "traps like V8 for %s and %s",
  async (declaration, instruction, reason) => {
    const binary = await assemble(`(module ${declaration} (func (export "_start") (drop ${instruction})))`);
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), { env: { memory } });
    expect(() => (exports._start as () => void)()).toThrow(WebAssembly.RuntimeError);
    const { status, stderr } = run(binary);
    expect(status).not.toBe(0);
    expect(stderr).toContain(reason);
  },
  60_000,
);

posix(
  "limits each notify and counts all woken threads without changing the word",
  async () => {
    const binary = await assemble(`(module
    ${MEMORY}
    (func (export "wait") (result i32) (memory.atomic.wait32 (i32.const 0) (i32.const 0) (i64.const 3000000000)))
    (func (export "notify") (result i32) (memory.atomic.notify (i32.const 0) (i32.const 2)))
    (func (export "expire") (result i32) (memory.atomic.wait32 (i32.const 0) (i32.const 0) (i64.const 1000000))))`);
    const { status, stderr, stdout } = run(binary, {
      entries: { names: ["wait", "notify", "expire"] },
      text: String.raw`
#include <pthread.h>
#include <stdio.h>
u32 js2_wait(void), js2_notify(void), js2_expire(void);
static u32 ready;
static void *task(void *result) {
  __atomic_add_fetch(&ready, 1, __ATOMIC_SEQ_CST);
  *(u32 *)result = js2_wait();
  return NULL;
}
int main(int argc, char **argv) {
  js2_prepare(argc, argv);
  if (js2_expire() != 2 || js2_notify() != 0) return 4;
  pthread_t ids[3];
  u32 results[3];
  for (int i = 0; i < 3; i++)
    if (pthread_create(&ids[i], NULL, task, &results[i])) return 1;
  while (__atomic_load_n(&ready, __ATOMIC_SEQ_CST) < 3) usleep(1000);
  /* A thread can still be entering the wait. Count later wakes too, up to the timeout. */
  u32 total = 0;
  for (int i = 0; total < 3 && i < 1000; i++) {
    usleep(1000);
    u32 count = js2_notify();
    if (count > 2) return 2;
    total += count;
  }
  for (int i = 0; i < 3; i++)
    if (pthread_join(ids[i], NULL) || results[i]) return 3;
  printf("%u %u\n", total, js2_notify());
  return 0;
}`,
    });
    expect({ status, stderr, output: stdout.toString() }).toEqual({ status: 0, stderr: "", output: "3 0\n" });
  },
  60_000,
);
