// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10122: atomic instructions and the memory that programs share, in programs for this machine.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import type { ProgramMain } from "../src/native/build-executable.js";
import { SHARED_BYTES, SHARED_BYTES_IMPORT } from "../src/shared/contracts/shared-bytes.js";
import { assemble, nativeProgram, writtenInV8 } from "./native-helpers.js";
import { ACCESSES, inEngine } from "./shared-buffer-accesses.js";

const SLOW = 300_000;

/** What the program writes to both outputs, and its status. */
function ran(binary: Uint8Array, main?: ProgramMain, input?: string) {
  const program = nativeProgram(binary, {}, main);
  try {
    return program.run([], input);
  } finally {
    program.remove();
  }
}

/** A program that writes the 64 bit results of `values`, each of which starts from the same bytes. */
const writes = (values: readonly string[]): string => `(module
  (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
  (memory (export "memory") 1)
  (data (i32.const 0) "\\00\\08\\00\\00")
  (func (export "_start")
    ${values
      .map(
        (value, i) => `
    (i64.store (i32.const 64) (i64.const 0x8182838485868788))
    (i64.store (i32.const ${2048 + 16 * i}) ${value})
    (i64.store (i32.const ${2056 + 16 * i}) (i64.load (i32.const 64)))`,
      )
      .join("")}
    (i32.store (i32.const 4) (i32.const ${16 * values.length}))
    (drop (call $write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 32)))))`;
const word = (value: string): string => `(i64.extend_i32_u ${value})`;
const done = (line: string): string => `(block (result i64) ${line} (i64.const 1))`;
const AT = "(i32.const 64)";

it("does what V8 does for each atomic instruction", async () => {
  const values = [
    word(`(i32.atomic.load offset=4 ${AT})`),
    `(i64.atomic.load ${AT})`,
    word(`(i32.atomic.load8_u offset=3 ${AT})`),
    word(`(i32.atomic.load16_u offset=2 ${AT})`),
    done(`(i32.atomic.store offset=4 ${AT} (i32.const -2))`),
    done(`(i64.atomic.store ${AT} (i64.const -3))`),
    done(`(i32.atomic.store8 offset=5 ${AT} (i32.const 0x1ff))`),
    done(`(i32.atomic.store16 offset=6 ${AT} (i32.const 0x12345))`),
    word(`(i32.atomic.rmw.add ${AT} (i32.const 0x7fffffff))`),
    word(`(i32.atomic.rmw.cmpxchg ${AT} (i32.const 0x85868788) (i32.const 1))`),
    word(`(i32.atomic.rmw.cmpxchg ${AT} (i32.const 0x85868789) (i32.const 1))`),
    `(i64.atomic.rmw.cmpxchg ${AT} (i64.const 0x8182838485868788) (i64.const 1))`,
    word(`(i32.atomic.rmw8.cmpxchg_u ${AT} (i32.const 0x88) (i32.const 0x1fe))`),
    // The bits above those that are there do not count.
    word(`(i32.atomic.rmw8.cmpxchg_u ${AT} (i32.const 0x188) (i32.const 7))`),
    word(`(i32.atomic.rmw16.cmpxchg_u offset=2 ${AT} (i32.const 0x8586) (i32.const 9))`),
    word(`(i32.atomic.rmw16.cmpxchg_u offset=2 ${AT} (i32.const -31354) (i32.const 9))`),
  ];
  const binary = await assemble(writes(values));
  expect(ran(binary).stdout.toString("hex")).toBe(writtenInV8(binary).toString("hex"));
  const { status, stderr } = ran(await assemble(writes([word(`(i32.atomic.load offset=2 ${AT})`)])));
  expect([status, stderr]).toEqual([
    134,
    "js2: the program stopped: atomic access to an address that is no multiple of its size\n",
  ]);
});

/** Four processes with one memory. Each adds, then waits until the first process wakes it. */
const FOUR_PROCESSES = String.raw`
#include <stdio.h>
#include <sys/wait.h>
u32 js2_allocate(u32, u32); u64 js2_read(u32, u32); u64 js2_exchange(u32, u32, u64, u64);
u32 js2_enlist(u32, u32, u64); u32 js2_notify(u32, double); u32 js2_isWoken(u32); u32 js2_leave(u32);
u32 js2_mail(void); void js2_sleep(u32, double);
static void add(u32 at) {
  for (;;) {
    u64 old = js2_read(at, 8);
    if (js2_exchange(at, 8, old, old + 1) == old) return;
  }
}
int main(int argc, char **argv) {
  js2_prepare(argc, argv);
  u32 block = js2_allocate(16, 16);
  for (int i = 0; i < 4; i++)
    if (!fork()) {
      for (int n = 0; n < 100000; n++) add(block);
      u32 waiter = js2_enlist(block + 8, 8, 0);
      while (!js2_isWoken(waiter)) {
        u32 mail = js2_mail();
        if (!js2_isWoken(waiter)) js2_sleep(mail, 1.0 / 0.0);
      }
      _exit(js2_leave(waiter) == 1 ? 0 : 1);
    }
  u32 woken = 0;
  while (woken < 4) woken += js2_notify(block + 8, 1);
  int failed = 0;
  for (int status; wait(&status) > 0;) failed |= status;
  printf("%llu %d %u\n", (unsigned long long)js2_read(block, 8), failed, js2_notify(block + 8, 1.0 / 0.0));
  return 0;
}`;

it("shares the memory with other processes", async () => {
  const functions = Object.entries(SHARED_BYTES);
  const list = (kind: string, types: readonly string[]): string => (types.length ? `(${kind} ${types.join(" ")})` : "");
  const imports = functions.map(
    ([name, { params, results }]) =>
      `(import "${SHARED_BYTES_IMPORT}" "${name}" (func $${name} ${list("param", params)} ${list("result", results)}))`,
  );
  const exported = functions.map(([name]) => `(export "${name}" (func $${name}))`);
  const binary = await assemble(`(module ${[...imports, ...exported].join("\n")})`);
  const { stdout, stderr } = ran(binary, {
    text: FOUR_PROCESSES,
    entries: { names: functions.map(([name]) => name) },
  });
  expect(stdout + stderr).toBe("400000 0 0\n");
});

/** It prints texts only: for an unknown value a program needs the library that shows one, which takes long to build. */
const PROGRAM = `import { readSync, writeSync } from "node:fs";
  ${ACCESSES}
  console.log(accesses()); console.log(lengths()); console.log(names());
  const words = new Int32Array(new SharedArrayBuffer(8));
  __js2wasm_shared_buffer_name(words.buffer);
  console.log(String(Atomics.wait(words, 1, 1)) + " " + String(Atomics.wait(words, 1, 0, 2)));
  Atomics.waitAsync(words, 1, 0, 20).value.then((end) => console.log(String(end)));
  Atomics.waitAsync(words, 0, 0).value.then((end) => console.log(String(end)));
  console.log(String(Atomics.notify(words, 0)));
  const line = new Uint8Array(new SharedArrayBuffer(12), 3, 6);
  console.log(String(readSync(0, line, 1, 5, null)) + " " + text(line));
  line[5] = 10;
  writeSync(1, line, 2, 4);`;
it(
  "answers as the engine does",
  async () => {
    const { binary, errors } = await compile(PROGRAM, {
      target: "linear",
      environment: "wasi",
      laneWidth: "open",
      optimize: false,
      fileName: "shared.js",
      skipSemanticDiagnostics: true,
    });
    expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
    // Lets the test runner hear from this thread between the two long steps.
    await new Promise((resume) => setTimeout(resume, 10));
    const { stdout, stderr } = ran(binary, undefined, "abcdefgh");
    const texts = ["accesses", "lengths", "names"].map((name) => inEngine[name]!());
    expect((stdout + stderr).split("\n")).toEqual([
      ...texts,
      "not-equal timed-out",
      "1",
      "5 0,97,98,99,100,101,",
      "bcd",
      "ok",
      "timed-out",
      "",
    ]);
  },
  SLOW,
);
