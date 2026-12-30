// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10463: exercise the Node host used by test:cpython, including its real worker entry.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { testRuntime } from "./dogfood/cpython/snapshot.mjs";
import { assemble } from "./native-helpers.js";

const MEMORY = '(import "env" "memory" (memory 1 4 shared))';
const SPAWN = '(import "wasi" "thread-spawn" (func $spawn (param i32) (result i32)))';
const WAIT = "(drop (memory.atomic.wait32 (i32.const 0) (i32.const 0) (i64.const -1)))";

function program(main: string, thread: string, fields = "") {
  return `(module ${MEMORY} ${SPAWN} ${fields}
    (export "memory" (memory 0))
    (func (export "__module_init") ${main})
    (func (export "wasi_thread_start") (param $id i32) (param $arg i32) ${thread})
    (func (export "__stdout_prepare") (result i32) (i32.const 4))
    (func (export "__stdout_char") (param i32) (result i32)
      (i32.add (i32.const 48) (i32.load8_u offset=4 (local.get 0)))))`;
}

const NESTED = program(
  `
  (if (i32.load (i32.const 4)) (then unreachable))
  (i32.store8 (i32.const 4) (call $spawn (i32.const 7)))
  ${WAIT}
`,
  `
  (if (i32.eq (local.get $arg) (i32.const 7))
    (then
      (i32.store8 (i32.const 5) (local.get $id))
      (drop (call $spawn (i32.const 8))))
    (else
      (i32.store8 (i32.const 6) (local.get $id))
      (i32.store8 (i32.const 7) (local.get $arg))
      (i32.atomic.store (i32.const 0) (i32.const 1))
      (drop (memory.atomic.notify (i32.const 0) (i32.const 1)))))
`,
);

// Run with the same TypeScript loader as scripts/check-cpython.mjs. A leaked worker keeps this process alive.
async function run(wat: string | Uint8Array, { timeout = 10000, twice = false, preload = "" } = {}) {
  const script = `
    (async()=>{
      const {wasmRunner} = await import("./tests/dogfood/cpython/targets.mjs");
      const binary = require("node:fs").readFileSync(0);
      const run = wasmRunner({binary,address:64},${timeout});
      console.log(await run("test.test_bool"));
      if (${twice}) console.log(await run("test.test_unary"));
    })().catch(error=>console.log("error: "+error.message));
  `;
  const args = ["--import", "tsx"];
  if (preload) args.push("--import", "data:text/javascript," + encodeURIComponent(preload));
  const result = spawnSync(process.execPath, [...args, "-e", script], {
    input: typeof wat === "string" ? await assemble(wat) : wat,
    encoding: "utf8",
    timeout: 20000,
    killSignal: "SIGKILL",
  });
  if (result.error) throw result.error;
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

it("starts a grandchild while the root waits and isolates consecutive invocations", async () => {
  expect(await run(NESTED, { twice: true })).toBe("2238\n2238");
}, 30000);

// The root stays in Wasm while its peer grows the shared memory. A blocking
// wait can refresh the engine's bounds and hide the stale-page problem.
function afterGrowth(main: string) {
  return program(
    `(local $count i32)
     (drop (call $spawn (i32.const 0)))
     (loop $spin (br_if $spin (i32.eqz (i32.atomic.load (i32.const 0)))))
     ${main}`,
    `(if (i32.ne (memory.grow (i32.const 1)) (i32.const 1)) (then unreachable))
     (i32.store8 (i32.const 65540) (i32.const 6))
     (i32.atomic.store (i32.const 0) (i32.const 1))`,
    '(data "\\08\\01")',
  );
}

it.each([
  ["size", "(i32.store8 (i32.const 4) (memory.size))", "2000"],
  ["copy source", "(memory.copy (i32.const 4) (i32.const 65540) (i32.const 1))", "6000"],
  [
    "copy destination",
    `
    (i32.store8 (i32.const 5) (i32.const 3))
    (memory.copy (i32.const 131071) (i32.const 5) (i32.const 1))
    (i32.store8 (i32.const 4) (i32.load8_u (i32.const 131071)))`,
    "3300",
  ],
  [
    "fill",
    `
    (memory.fill (i32.const 65535) (i32.const 7) (i32.const 3))
    (memory.copy (i32.const 65536) (i32.const 65535) (i32.const 4))
    (memory.copy (i32.const 4) (i32.const 65536) (i32.const 4))`,
    "7770",
  ],
  [
    "passive data",
    `
    (memory.init 0 (i32.const 65536) (i32.const 0) (i32.const 2))
    (memory.copy (i32.const 4) (i32.const 65536) (i32.const 2))`,
    "8100",
  ],
])(
  "observes a worker's new page in %s without another host call",
  async (_, body, expected) => {
    expect(await run(afterGrowth(body))).toBe(expected);
  },
  30000,
);

it("evaluates operands once and checks even an empty range against the actual end", async () => {
  const wat = afterGrowth(`
    (memory.copy (i32.const 4) (i32.const 65540)
      (local.tee $count (i32.add (local.get $count) (i32.const 1))))
    (i32.store8 (i32.const 5) (local.get $count))
    (memory.fill (i32.const 131072) (i32.const 0) (i32.const 0))`);
  expect(await run(wat)).toBe("6100");
  expect(await run(wat.replace("131072", "131073"))).toContain("out of bounds");
  const pastEnd = afterGrowth("(memory.copy (i32.const 131071) (i32.const 0) (i32.const 2))");
  expect(await run(pastEnd)).toContain("out of bounds");
}, 30000);

it("keeps scratch locals separate from parameters and existing locals", async () => {
  const wat = program(
    `(drop (call $spawn (i32.const 5))) ${WAIT}`,
    `(local $value i64)
     (local.set $value (i64.const 3))
     (memory.fill (i32.const 4) (i32.const 1) (i32.const 4))
     (i32.store8 (i32.const 4) (local.get $id))
     (i32.store8 (i32.const 5) (local.get $arg))
     (i32.store8 (i32.const 6) (i32.wrap_i64 (local.get $value)))
     (i32.atomic.store (i32.const 0) (i32.const 1))
     (drop (memory.atomic.notify (i32.const 0) (i32.const 1)))`,
  );
  expect(await run(wat)).toBe("2531");
}, 30000);

it("rejects a guest access to what would become a scratch local", async () => {
  const wat = program("(local i32) (memory.fill (i32.const 4) (local.get 0) (i32.const 1))", "");
  const binary = Buffer.from(await assemble(wat));
  const read = binary.indexOf(Buffer.from([0x20, 0, 0x41, 1, 0xfc, 11]));
  expect(read).toBeGreaterThan(0);
  binary[read + 1] = 1;
  expect(await run(binary)).toContain("Invalid shared WASI program");
}, 30000);

it("propagates a worker trap even if the root is blocked", async () => {
  expect(await run(program(`(drop (call $spawn (i32.const 0))) ${WAIT}`, "unreachable"))).toContain("unreachable");
}, 30000);

it("keeps a child trap that is in flight when the parent returns", async () => {
  // Wake the parent only after the child has thrown, then hold back Node's error event.
  const wakeOnError = `
    import {workerData} from "node:worker_threads";
    if (workerData?.id) process.on("uncaughtExceptionMonitor", () => {
      const words = new Int32Array(workerData.memory.buffer);
      Atomics.store(words, 0, 1);
      Atomics.notify(words, 0);
      Atomics.wait(words, 1, 0, 250);
    });
  `;
  const wat = program(`(drop (call $spawn (i32.const 0))) ${WAIT}`, "unreachable");
  expect(await run(wat, { preload: wakeOnError })).toContain("unreachable");
}, 30000);

it("terminates the entire invocation on timeout", async () => {
  expect(await run(program(`(drop (call $spawn (i32.const 0))) ${WAIT}`, WAIT), { timeout: 1200 })).toBe(
    "error: timeout",
  );
}, 30000);

it("ends a detached worker after the parent returns", async () => {
  expect(await run(program("(drop (call $spawn (i32.const 0)))", WAIT))).toBe("0000");
}, 30000);

it("refuses a spawn import without a worker entry", async () => {
  expect(await run(NESTED.replace("wasi_thread_start", "missing"))).toContain("requires wasi_thread_start");
}, 30000);

it("refuses a spawn import backed by private memory", async () => {
  const privateModule = NESTED.replace(MEMORY, "").replace(SPAWN, SPAWN + " (memory 1 4)");
  expect(await run(privateModule)).toContain("requires shared env.memory");
}, 30000);

it("identifies a prelinked interpreter and rejects conflicting extension inputs", () => {
  const folder = mkdtempSync(join(tmpdir(), "js2-prelinked-"));
  try {
    const binary = Buffer.from("separate wasm");
    const library = Buffer.from("matching library");
    writeFileSync(join(folder, "interpreter.wasm"), binary);
    writeFileSync(join(folder, "interpreter-library.json.br"), library);
    const runtime = testRuntime(undefined, folder);
    expect(runtime.extensions.size).toBe(0);
    expect(runtime.binary).toEqual(binary);
    expect(runtime.library).toEqual(library);
    const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
    expect(runtime.prelinked).toEqual({
      interpreterSha256: digest(binary),
      librarySha256: digest(library),
    });
    expect(() => testRuntime("unsuitable", folder)).toThrow(/either --interpreter or --test-modules/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
