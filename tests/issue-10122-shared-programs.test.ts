// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10122: compiled programs on several threads that share the bytes of their SharedArrayBuffers.
import { Worker } from "node:worker_threads";
import { beforeAll, describe, expect, it } from "vitest";
import { sharedBytesModule } from "../src/compiler/shared-bytes-module.js";
import { compile } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { ACCESSES, inEngine } from "./shared-buffer-accesses.js";
import { SHARED_BYTES_IMPORT, SHARED_BYTES_PAGES } from "../src/shared/contracts/shared-bytes.js";

const SLOW = 180_000;

const PROGRAM = `${ACCESSES}
  export function text_accesses() { return accesses(); }
  export function text_letters() { return letters(); }
  export function text_lengths() { return lengths(); }
  export function text_names() { return names(); }
  const words = (name: number) => new Int32Array(__js2wasm_shared_buffer_named(name));
  export function make(length: number): number { return __js2wasm_shared_buffer_name(new SharedArrayBuffer(length)); }
  export function get(name: number, at: number): number { return words(name)[at]; }
  export function put(name: number, at: number, value: number): void { words(name)[at] = value; }
  export function add(name: number, times: number): void {
    const a = words(name);
    const big = new BigInt64Array(a.buffer);
    for (let i = 0; i < times; i++) { Atomics.add(a, 0, 1); Atomics.sub(big, 1, 1n); }
  }
  const ENDS = ["ok", "timed-out", "not-equal"];
  export function fill(name: number, value: number): number {
    const a = words(name);
    let wrong = 0;
    for (let round = 0; round < 20; round++) {
      a.fill(value);
      for (let i = 1; i < a.length; i++) if (a[i] !== value) wrong++;
    }
    return wrong;
  }
  export function keepPutting(name: number, value: number): void {
    const a = words(name);
    while (Atomics.load(a, 1) !== -1) a[0] = value;
  }
  export function wait(name: number, expected: number, limit: number): number {
    return ENDS.indexOf(Atomics.wait(words(name), 5, expected, limit));
  }
  let later = -1;
  export function waitLater(name: number, limit: number): number {
    const { async, value } = Atomics.waitAsync(words(name), 5, 0, limit);
    if (!async) return ENDS.indexOf(value);
    value.then((end) => { later = ENDS.indexOf(end); });
    return 100;
  }
  export function heard(): number { return later; }
  export function wake(name: number, count: number): number { return Atomics.notify(words(name), 5, count); }`;

const NAMES_BYTES = "export function f() { return __js2wasm_shared_buffer_name(new SharedArrayBuffer(8)); }";

interface Program {
  make(length: number): number;
  get(name: number, at: number): number;
  put(name: number, at: number, value: number): void;
  add(name: number, times: number): void;
  fill(name: number, value: number): number;
  keepPutting(name: number, value: number): void;
  wait(name: number, expected: number, limit: number): number;
  waitLater(name: number, limit: number): number;
  heard(): number;
  wake(name: number, count: number): number;
}

const bytesModule = new WebAssembly.Module(sharedBytesModule() as BufferSource);
const newMemory = () => new WebAssembly.Memory({ initial: 1, maximum: SHARED_BYTES_PAGES, shared: true });
/** The same text runs on each thread. */
const START = `(module, bytesModule, memory) => {
  const bytes = new WebAssembly.Instance(bytesModule, { "${SHARED_BYTES_IMPORT}": { memory } }).exports;
  const env = { __monotonic_now: () => performance.now() };
  return new WebAssembly.Instance(module, { env, "${SHARED_BYTES_IMPORT}": bytes }).exports;
}`;
const start: (...parts: [WebAssembly.Module, WebAssembly.Module, WebAssembly.Memory]) => Program = new Function(
  `return ${START}`,
)();

it(
  "is not for a program that must not tell the time",
  async () => {
    const { errors } = await compile(NAMES_BYTES, {
      fileName: "shared.js",
      hideTime: true,
      skipSemanticDiagnostics: true,
    });
    expect(errors.map(({ message }) => message)).toEqual([
      "'hideTime' forbids this program, which uses memory of other threads: that could tell it the time.",
    ]);
  },
  SLOW,
);

describe.each(["standalone", "linear"] as const)("#10122 programs that share buffers, on %s", (target) => {
  let result: Awaited<ReturnType<typeof compile>>;
  let module: WebAssembly.Module;
  beforeAll(async () => {
    // Lets the test runner hear from this thread between two long compilations.
    await new Promise((resume) => setTimeout(resume, 10));
    result = await compile(PROGRAM, { target, fileName: "shared.ts", skipSemanticDiagnostics: true });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    module = new WebAssembly.Module(result.binary as BufferSource);
  }, SLOW);

  const onThread = (memory: WebAssembly.Memory, name: keyof Program, ...args: number[]) =>
    new Promise<number>((resolve, reject) => {
      const script = `
        const { workerData: { parts, name, args }, parentPort } = require("node:worker_threads");
        parentPort.postMessage((${START})(...parts)[name](...args));`;
      const worker = new Worker(script, {
        eval: true,
        workerData: { parts: [module, bytesModule, memory], name, args },
      });
      worker.once("message", resolve);
      worker.once("error", reject);
    });
  const wakeAll = async (program: Program, name: number, count: number) => {
    let woken = 0;
    while (woken < count) {
      woken += program.wake(name, 1);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  };

  const textOf = (name: string): string => {
    const memory = newMemory();
    const imports = buildCompiledImports(result, {});
    const bytes = new WebAssembly.Instance(bytesModule, { [SHARED_BYTES_IMPORT]: { memory } }).exports;
    const instance = new WebAssembly.Instance(module, { ...imports, [SHARED_BYTES_IMPORT]: bytes } as never);
    imports.setInstance?.(instance);
    const exports = wrapCompiledExports(result, instance) as Record<string, () => string>;
    return exports[`text_${name}`]!();
  };

  it.each(["accesses", "lengths", "names"])("answers as the engine does: %s", (name) => {
    expect(textOf(name)).toBe(inEngine[name]!());
  });

  it("reads and writes shared bytes as letters", () => {
    const hex = "00ff10fe00fbffbf0102000000000000";
    const base64 = Buffer.from(hex, "hex").subarray(1, 12).toString("base64");
    expect(textOf("letters")).toBe([hex, base64, 8, 5].join("|"));
  });

  it("sees what another program wrote, and keeps its own objects", () => {
    const memory = newMemory();
    const [one, two] = [start(module, bytesModule, memory), start(module, bytesModule, memory)];
    const [first, second] = [one.make(16), two.make(16)];
    expect(first).not.toBe(second);
    one.put(first, 3, -7);
    two.put(second, 3, 8);
    expect([two.get(first, 3), one.get(second, 3), one.get(first, 2)]).toEqual([-7, 8, 0]);
  });

  it(
    "loses no addition of four threads",
    async () => {
      const memory = newMemory();
      const program = start(module, bytesModule, memory);
      const name = program.make(32);
      await Promise.all([1, 2, 3, 4].map(() => onThread(memory, "add", name, 1_000_000)));
      expect([program.get(name, 0), program.get(name, 2)]).toEqual([4_000_000, -4_000_000]);
    },
    SLOW,
  );

  it("fills with its own value while another thread writes", async () => {
    const memory = newMemory();
    const program = start(module, bytesModule, memory);
    const name = program.make(80_000);
    const other = onThread(memory, "keepPutting", name, 9);
    while (program.get(name, 0) !== 9) await new Promise((resolve) => setTimeout(resolve, 1));
    expect(program.fill(name, 7)).toBe(0);
    program.put(name, 1, -1);
    await other;
  });

  it("wakes threads, and lets them time out", async () => {
    const memory = newMemory();
    const program = start(module, bytesModule, memory);
    const name = program.make(32);
    expect([program.wake(name, 1), program.wait(name, 1, 1_000), program.wait(name, 0, 5)]).toEqual([0, 2, 1]);
    const waits = [1, 2, 3].map(() => onThread(memory, "wait", name, 0, Infinity));
    const short = onThread(memory, "wait", name, 0, 0);
    await wakeAll(program, name, 3);
    expect(await Promise.all(waits)).toEqual([0, 0, 0]);
    expect(await short).toBe(1);
    expect(program.wake(name, Infinity)).toBe(0);
  });

  it("settles a promise once another program has woken its waiter", () => {
    const memory = newMemory();
    const [one, two] = [start(module, bytesModule, memory), start(module, bytesModule, memory)];
    const name = one.make(32);
    expect([one.waitLater(name, 0), one.waitLater(name, Infinity), two.waitLater(name, Infinity)]).toEqual([
      1, 100, 100,
    ]);
    // The first of both programs' waiters is woken first.
    expect([two.wake(name, 1), one.get(name, 0), one.heard(), two.heard()]).toEqual([1, 0, 0, -1]);
    expect([two.wake(name, 5), two.heard()]).toEqual([1, 0]);
    expect([one.waitLater(name, 5), one.heard()]).toEqual([100, 1]);
  });
});
