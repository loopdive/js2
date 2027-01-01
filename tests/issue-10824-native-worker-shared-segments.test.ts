// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { withMemoryImage } from "../src/native/memory-image.js";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { assemble, nativeProgram } from "./native-helpers.js";

const MEMORY = '(import "env" "memory" (memory 17 17 shared))';
const GAP = 1 << 19;
const ENTRY = '(func (export "wasi_thread_start") (param i32 i32) (i32.store8 (local.get 0) (local.get 1)))';
const SEGMENTS = `(data (i32.const 0) "${"a".repeat(GAP)}")
  (data (i32.const ${GAP + 1}) "${"b".repeat(GAP)}")`;

it("keeps the original boundaries only for shared memory", async () => {
  const fn = '(import "env" "f" (func))';
  const shared = await assemble(`(module ${fn} ${MEMORY} ${SEGMENTS})`);
  expect(withMemoryImage(shared) === shared).toBe(true);
  const own = await assemble(`(module ${fn} (memory 17) ${SEGMENTS})`);
  expect(withMemoryImage(own) === own).toBe(false);
});

it("copies even a single page-aligned segment again for the next worker", async () => {
  const binary = await assemble(`(module ${MEMORY} ${ENTRY} (data (i32.const 0) "${"a".repeat(2 * GAP)}"))`);
  const llvm = moduleToLlvm(binary, { names: ["wasi_thread_start"] });
  expect(llvm.includes("call void @llvm.memcpy.")).toBe(true);
  expect(llvm.includes("call void @js2_memory_image(")).toBe(false);
});

it.skipIf(process.platform === "win32")(
  "restores active bytes but preserves the parent's byte in the gap on worker startup",
  async () => {
    const binary = await assemble(`(module ${MEMORY} ${ENTRY} ${SEGMENTS})`);
    const module = new WebAssembly.Module(binary as BufferSource);
    const memory = new WebAssembly.Memory({ initial: 17, maximum: 17, shared: true });
    const instance = () =>
      new WebAssembly.Instance(module, { env: { memory } }).exports.wasi_thread_start as (
        at: number,
        byte: number,
      ) => void;
    const parent = instance();
    parent(GAP - 1, 120);
    parent(GAP, 121);
    instance()(GAP + 2, 122);
    const expected = new Uint8Array(memory.buffer, GAP - 1, 4);
    expect([...expected]).toEqual([97, 121, 98, 122]);
    const program = nativeProgram(
      binary,
      { optimize: false },
      {
        entries: { names: ["wasi_thread_start"] },
        text: `
#include <pthread.h>
void js2_wasi_thread_start(u32, u32);
static void *task(void *unused) {
  js2_initialize();
  js2_wasi_thread_start(${GAP + 2}, 122);
  return NULL;
}
int main(int argc, char **argv) {
  js2_prepare(argc, argv);
  js2_wasi_thread_start(${GAP - 1}, 120);
  js2_wasi_thread_start(${GAP}, 121);
  pthread_t id;
  if (pthread_create(&id, NULL, task, NULL) || pthread_join(id, NULL)) return 1;
  return fwrite(js2_memories[0]->base + ${GAP - 1}, 1, 4, stdout) != 4;
}`,
      },
    );
    try {
      const { status, stderr, stdout } = program.run();
      expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
      expect([...stdout]).toEqual([...expected]);
    } finally {
      program.remove();
    }
  },
  60_000,
);
