// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10453: the guest asks for two workers. The first worker starts another one.
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { expect, it } from "vitest";
import { nativeSources, type ProgramMain } from "../src/native/build-executable.js";
import { assemble, nativeProgram } from "./native-helpers.js";

const MEMORY = '(import "env" "memory" (memory 1 4 shared))';
const SPAWN = '(import "wasi" "thread-spawn" (func $spawn (param i32) (result i32)))';
const START = '(func (export "wasi_thread_start") (param $id i32) (param $at i32)';
const PROGRAM = `(module
  ${MEMORY} ${SPAWN}
  (global $local (mut i32) (i32.const 16))
  (func $initialize (global.set $local (i32.add (global.get $local) (i32.const 1))))
  (start $initialize)
  (func $request (param $at i32)
    (i32.store (local.get $at) (call $spawn (local.get $at))))
  ${START}
    (i32.store offset=4 (local.get $at) (local.get $id))
    (i32.store offset=8 (local.get $at) (global.get $local))
    (global.set $local (local.get $id))
    (if (i32.eqz (local.get $at)) (then (call $request (i32.const 32))))
    ;; wasi-libc's allocator spins on an ordinary load between atomic attempts.
    (if (i32.eq (local.get $at) (i32.const 32)) (then
      (i32.atomic.store (i32.const 60) (i32.const 1))
      (drop (memory.atomic.notify (i32.const 60) (i32.const 1)))
      (loop $spin (br_if $spin (i32.eqz (i32.load (i32.const 64)))))))
    (i32.store offset=12 (local.get $at) (memory.grow (i32.const 1)))
    (drop (i32.atomic.rmw.add (i32.const 48) (i32.const 1)))
    (drop (memory.atomic.notify (i32.const 48) (i32.const 1))))
  (func (export "run") (result i32) (local $count i32)
    (global.set $local (i32.const 99))
    (call $request (i32.const 0))
    (call $request (i32.const 16))
    (if (i32.eq (memory.atomic.wait32 (i32.const 60) (i32.const 0) (i64.const 5000000000)) (i32.const 2))
      (then unreachable))
    (i32.store (i32.const 64) (i32.const 1))
    (block $done (loop $again
      (local.set $count (i32.atomic.load (i32.const 48)))
      (br_if $done (i32.eq (local.get $count) (i32.const 3)))
      (if (i32.eq (memory.atomic.wait32 (i32.const 48) (local.get $count) (i64.const 5000000000)) (i32.const 2))
        (then unreachable))
      (br $again)))
    ;; Query the growth counter itself. V8 may refresh its cached memory.size only
    ;; after this Wasm invocation returns to JavaScript.
    (i32.store (i32.const 52) (memory.grow (i32.const 0)))
    (i32.store (i32.const 56) (memory.grow (i32.const 1)))
    (global.get $local))
  (func (export "word") (param i32) (result i32) (i32.load (local.get 0))))`;

const MAIN: ProgramMain = {
  entries: { names: ["run", "word"] },
  text: String.raw`
#include <stdio.h>
u32 js2_run(void), js2_word(u32);
int main(int argc, char **argv) {
  js2_prepare(argc, argv);
  printf("%u", js2_run());
  for (u32 at = 0; at < 60; at += 4) printf(" %u", js2_word(at));
  return 0;
}`,
};

function check([parent, ...words]: number[]) {
  expect(parent).toBe(99);
  const ids = [words[0], words[4], words[8]];
  expect(new Set(ids).size).toBe(3);
  for (const id of ids) {
    expect(id).toBeGreaterThan(1);
    expect(id).toBeLessThan(1 << 29);
  }
  expect([words[1], words[5], words[9]]).toEqual(ids);
  expect([words[2], words[6], words[10]]).toEqual([17, 17, 17]);
  expect([words[3], words[7], words[11]].sort()).toEqual([1, 2, 3]);
  expect(words.slice(12)).toEqual([3, 4, 0xffffffff]);
}

const posix = it.skipIf(process.platform === "win32");

async function runNative(wat: string, main?: ProgramMain) {
  const program = nativeProgram(await assemble(wat), { optimize: true }, main);
  try {
    return program.run();
  } finally {
    program.remove();
  }
}

posix(
  "starts workers from the guest with fresh instances and shared growth",
  async () => {
    const { status, stderr, stdout } = await runNative(PROGRAM, MAIN);
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    check(stdout.toString().split(" ").map(Number));
  },
  60_000,
);

posix(
  "serializes growth when the host starts the workers",
  async () => {
    const wat = `(module
    (import "env" "memory" (memory 1 9 shared))
    ${START}
      (i32.store (local.get $at) (memory.grow (i32.const 1))))
    (func (export "size") (result i32) (memory.size)))`;
    const result = await runNative(wat, {
      entries: { names: ["wasi_thread_start", "size"] },
      text: String.raw`
#include <pthread.h>
void js2_wasi_thread_start(u32, u32);
u32 js2_size(void);
static void *task(void *index) {
  js2_initialize();
  u32 id = *(u32 *)index;
  js2_wasi_thread_start(id+2, id*4);
  return NULL;
}
int main(int argc, char **argv) {
  js2_prepare(argc, argv);
  pthread_t ids[8];
  u32 index[8];
  for(u32 i=0;i<8;i++){
    index[i]=i;
    if(pthread_create(&ids[i], NULL, task, &index[i])) return 1;
  }
  for(u32 i=0;i<8;i++) if(pthread_join(ids[i], NULL)) return 2;
  for(u32 i=0;i<8;i++) printf("%u ", load_u32(js2_memories[0]->base + 4*i));
  return js2_size() == 9 ? 0 : 3;
}`,
    });
    expect(result.status).toBe(0);
    expect(result.stdout.toString().trim().split(" ").map(Number).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  },
  60_000,
);

posix(
  "reports an exhausted worker stack on the alternate signal stack",
  async () => {
    const { status, stderr } = await runNative(`(module
    ${MEMORY} ${SPAWN}
    (func $deep (param $n i32) (result i32)
      (if (i32.eqz (local.get $n)) (then (return (i32.const 0))))
      (i32.add (call $deep (i32.add (local.get $n) (i32.const 1))) (call $deep (i32.const 1))))
    ${START} (i32.store (i32.const 0) (call $deep (local.get $id))))
    (func (export "_start")
      (drop (call $spawn (i32.const 0)))
      (drop (memory.atomic.wait32 (i32.const 0) (i32.const 0) (i64.const 5000000000)))))`);
    expect({ status, stderr }).toEqual({ status: 134, stderr: "js2: the program stopped: call stack exhausted\n" });
  },
  60_000,
);

it("uses the same worker contract in V8", async () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 4, shared: true });
  const module = new WebAssembly.Module((await assemble(PROGRAM)) as BufferSource);
  const script = `
    const { Worker, workerData, parentPort } = require("node:worker_threads");
    const { module: binary, memory, id, arg, script } = workerData;
    const spawn = arg => {
      const id = Atomics.add(new Uint32Array(memory.buffer), 18, 1) + 2;
      new Worker(script, { eval:true, workerData:{ ...workerData, id, arg } });
      return id;
    };
    const instance = new WebAssembly.Instance(binary,{env:{memory},wasi:{"thread-spawn":spawn}});
    if (id) instance.exports.wasi_thread_start(id,arg);
    else parentPort.postMessage(instance.exports.run());
  `;
  const worker = new Worker(script, { eval: true, workerData: { module, memory, script } });
  const [[parent], [status]] = await Promise.all([once(worker, "message"), once(worker, "exit")]);
  expect(status).toBe(0);
  expect(memory.buffer.byteLength).toBe(4 * 65536);
  check([parent, ...new Uint32Array(memory.buffer, 0, 15)]);
}, 30_000);

it("rejects incompatible thread imports and worker entries before linking", async () => {
  for (const [wat, error] of [
    [`(module ${SPAWN} (memory 1) ${START}))`, /shared memory/],
    [`(module ${MEMORY} ${SPAWN})`, /wasi_thread_start/],
    [`(module ${MEMORY} ${SPAWN} (func (export "wasi_thread_start") (param i32)))`, /wasi_thread_start/],
    [`(module ${MEMORY} ${SPAWN.replace("(result i32)", "")} ${START}))`, /other parameters or results/],
  ] as const) {
    const binary = await assemble(wat);
    expect(() => nativeSources(binary, "aarch64-linux-gnu", MAIN)).toThrow(error);
  }
  const fork = '(import "js2:threads" "ask" (func (param f64 f64 f64) (result f64)))';
  const mixed = await assemble(PROGRAM.replace(SPAWN, `${SPAWN} ${fork}`));
  expect(() => nativeSources(mixed, "aarch64-linux-gnu", MAIN)).toThrow(/fork/);
  const binary = await assemble(PROGRAM);
  expect(() => nativeSources(binary, "x86_64-pc-windows-msvc", MAIN)).toThrow(/Windows/);
  const plain = await assemble('(module (func (export "_start")))');
  expect(nativeSources(plain, "aarch64-linux-gnu")["wasi-threads.c"]).toBeUndefined();
});
