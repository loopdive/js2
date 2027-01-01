// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10752: a native program with much data gets it in one image, whose pages the system maps. */
import { expect, it } from "vitest";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { withMemoryImage } from "../src/native/memory-image.js";
import { assemble, nativeProgram } from "./native-helpers.js";

const PAGE = 65536;
/** `count` segments of 1,000 bytes with gaps of 24; the last one writes over the one before. */
const segments = (count: number) =>
  Array.from({ length: count }, (_, i) => `(data (i32.const ${PAGE + 100 + i * 1024}) "${"ab".repeat(500)}")`)
    .concat(`(data (i32.const ${PAGE + 100 + (count - 1) * 1024}) "z")`)
    .join("\n");
const COUNT = 2048;
const LAST = PAGE + 100 + (COUNT - 1) * 1024;
const large = (before = "") => `(module
  (memory (export "memory") 40)
  ${before}
  ${segments(COUNT)}
  (func $expect (param i32 i32)
    (if (i32.ne (i32.load8_u (local.get 0)) (local.get 1)) (then unreachable)))
  (func (export "_start")
    (call $expect (i32.const ${PAGE + 99}) (i32.const 0))
    (call $expect (i32.const ${PAGE + 100}) (i32.const 97))
    (call $expect (i32.const ${PAGE + 1100}) (i32.const 0))
    (call $expect (i32.const ${LAST}) (i32.const 122))
    (call $expect (i32.const ${LAST + 1}) (i32.const 98))
    (i32.store8 (i32.const ${LAST}) (i32.const 121))
    (call $expect (i32.const ${LAST}) (i32.const 121))
    (call $expect (i32.const ${40 * PAGE - 1}) (i32.const 0))))`;

it("maps an image that reads and writes as the segments do", async () => {
  const binary = withMemoryImage(await assemble(large()));
  expect(WebAssembly.validate(binary as BufferSource)).toBe(true);
  expect(moduleToLlvm(binary)).toContain("call void @js2_memory_image(");
  const program = nativeProgram(binary);
  try {
    // Twice: what one run writes is not in the file.
    expect([program.run().status, program.run().status]).toEqual([0, 0]);
  } finally {
    program.remove();
  }
}, 60_000);

it("leaves data alone that is small, passive or far apart", async () => {
  const others = [
    `(module (memory 40) ${segments(64)})`,
    large(`(data $later "x") (func (memory.init $later (i32.const 0) (i32.const 0) (i32.const 1)))`),
    `(module (memory 4000) ${segments(COUNT)} (data (i32.const 200000000) "x"))`,
  ];
  for (const text of others) {
    const binary = await assemble(text);
    expect(withMemoryImage(binary)).toBe(binary);
  }
});

it.each([
  ["aarch64-apple-darwin", 16384],
  ["x86_64-pc-windows-msvc", 4096],
  ["aarch64-unknown-linux-gnu", 4096],
] as const)("aligns a page image for %s", async (system, alignment) => {
  const binary = withMemoryImage(await assemble(large()));
  const definition = moduleToLlvm(binary, { names: ["_start"] }, system)
    .split("\n")
    .find((line) => line.startsWith("@data0 ="));
  expect(definition?.endsWith(`, align ${alignment}`)).toBe(true);
});

it.runIf(process.platform === "darwin")(
  "shares the file until a write and copies unaligned ranges",
  async () => {
    const program = nativeProgram(await assemble(large()), undefined, {
      entries: { names: ["_start"] },
      text: `
#include <mach/mach_vm.h>
#include <mach/vm_statistics.h>
void js2__start(void);
static int external_page(u8 *at) {
  int flags, refs;
  if (mach_vm_page_query(mach_task_self(), (mach_vm_address_t)at, &flags, &refs)) return -1;
  return !!(flags & VM_PAGE_QUERY_PAGE_EXTERNAL);
}
int main(int argc, char **argv) {
  js2_prepare(argc, argv);
  u8 *at = js2_memories[0]->base + PAGE;
  if (external_page(at) != 1) return 1;
  js2__start();
  js2_memory_image(at + 1, at + 2 * PAGE, PAGE);
  if (external_page(at) != 0 || external_page(at + 2 * PAGE) != 1) return 2;
  return at[0] || at[101] != 'a' || at[102] != 'b';
}`,
    });
    try {
      expect(program.run().status).toBe(0);
    } finally {
      program.remove();
    }
  },
  60_000,
);
