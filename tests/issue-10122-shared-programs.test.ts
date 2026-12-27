// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10122: compiled programs on several threads that share the bytes of their SharedArrayBuffers.
import { Worker } from "node:worker_threads";
import { beforeAll, describe, expect, it } from "vitest";
import { sharedBytesModule } from "../src/compiler/shared-bytes-module.js";
import { compile } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { SHARED_BYTES_IMPORT, SHARED_BYTES_PAGES } from "../src/shared/contracts/shared-bytes.js";

const SLOW = 180_000;

/** What is done with the bytes of one program, whose buffers are others than those of `named`. */
const ACCESSES = `
  function text(a) { let s = ""; for (let i = 0; i < a.length; i++) s += a[i] + ","; return s; }
  function thrown(f) { try { f(); return "none"; } catch (error) { return error.name; } }
  function accesses() {
    const shared = new SharedArrayBuffer(64);
    const own = new Uint8Array(24).map((_, i) => i * 11);
    const bytes = new Uint8Array(shared), said = [];
    bytes.set(own, 3);
    said.push(text(bytes), text(new Uint8Array(shared.slice(2, 9))));
    bytes.copyWithin(5, 3, 20);
    said.push(text(bytes));
    bytes.copyWithin(1, 6, 30);
    said.push(text(bytes), bytes.indexOf(99), bytes.lastIndexOf(0), bytes.includes(250), bytes.indexOf(77, 12));
    const back = new Uint8Array(40);
    back.set(bytes.subarray(4, 30), 2);
    said.push(text(back));
    const words = new Int16Array(shared, 8, 12);
    words.fill(-1234, 2, 9);
    said.push(text(words), text(bytes), words.indexOf(-1234), words.lastIndexOf(-1234));
    const view = new DataView(shared, 5);
    view.setFloat64(3, Math.PI);
    view.setInt32(13, -5, true);
    view.setBigUint64(21, 2n ** 63n + 7n, true);
    said.push(view.getFloat64(3), view.getInt32(13), view.getInt32(13, true), String(view.getBigInt64(21)), text(bytes));
    const floats = new Float64Array(shared);
    floats[7] = -0.1;
    floats[1] = NaN;
    said.push(floats[7], floats.indexOf(NaN), floats.includes(NaN));
    said.push(text(bytes.subarray(0, 5)), text([...bytes].reverse()), bytes.toSorted((a, b) => b - a)[0]);
    const big = new BigInt64Array(shared);
    big[2] = -3n;
    said.push(String(big[2]), String(Atomics.add(big, 2, 5n)), String(Atomics.compareExchange(big, 2, 2n, 9n)));
    said.push(String(Atomics.compareExchange(big, 2, 2n, 1n)), String(Atomics.exchange(big, 2, -(2n ** 63n))), String(big[2]));
    const small = new Int8Array(shared);
    small[0] = 127;
    said.push(Atomics.add(small, 0, 300), Atomics.compareExchange(small, 0, 171 - 256, 4), Atomics.load(small, 0));
    said.push(Atomics.exchange(small, 0, Infinity), small[0], Atomics.store(small, 0, 257.5), small[0]);
    said.push(Atomics.and(small, 0, 3), Atomics.or(small, 0, 24), Atomics.xor(small, 0, -1), Atomics.sub(small, 0, 200), small[0]);
    said.push(Atomics.add(new Int32Array(2), 1, 7), Atomics.notify(new Int32Array(2), 0));
    return said.join("|");
  }
  function letters() {
    const bytes = new Uint8Array(new SharedArrayBuffer(16));
    bytes.setFromHex("00ff10fe");
    const { read, written } = bytes.subarray(5).setFromBase64("+/+/AQI=");
    return [bytes.toHex(), bytes.subarray(1, 12).toBase64(), read, written].join("|");
  }
  function lengths() {
    const buffer = new SharedArrayBuffer(4, { maxByteLength: 20 }), all = new Uint8Array(buffer), said = [];
    const part = new Uint8Array(buffer, 1, 2), view = new DataView(buffer, 2);
    said.push(buffer.byteLength, buffer.maxByteLength, buffer.growable, all.length, view.byteLength);
    buffer.grow(16);
    all[15] = 9;
    said.push(buffer.byteLength, all.length, part.length, view.byteLength, text(all));
    said.push(thrown(() => buffer.grow(15)), thrown(() => buffer.grow(21)), thrown(() => buffer.grow(16)));
    const fixed = new SharedArrayBuffer(8);
    said.push(fixed.growable, fixed.maxByteLength, fixed.byteLength, new SharedArrayBuffer(0).byteLength);
    said.push(thrown(() => new SharedArrayBuffer(4, { maxByteLength: 3 })), thrown(() => new Int32Array(fixed, 4, 2)));
    said.push(thrown(() => fixed.slice.call(new ArrayBuffer(8))), Object.prototype.toString.call(fixed));
    return said.join("|");
  }
  function names() {
    const one = new SharedArrayBuffer(8, { maxByteLength: 16 }), said = [];
    const two = __js2wasm_shared_buffer_named(__js2wasm_shared_buffer_name(one));
    new Uint8Array(one)[3] = 7;
    one.grow(12);
    said.push(one === two, two instanceof SharedArrayBuffer, two.byteLength, two.growable, new Uint8Array(two)[3]);
    said.push(thrown(() => __js2wasm_shared_buffer_name(new ArrayBuffer(8))), thrown(() => __js2wasm_shared_buffer_name(1)));
    return said.join("|");
  }`;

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

interface Program {
  make(length: number): number;
  get(name: number, at: number): number;
  put(name: number, at: number, value: number): void;
  add(name: number, times: number): void;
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

const inEngine = new Function(
  `const buffers = [];
  const __js2wasm_shared_buffer_named = (name) => {
    return structuredClone(buffers[name]);
  };
  const __js2wasm_shared_buffer_name = (buffer) => {
    Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength").get.call(buffer);
    return buffers.push(buffer) - 1;
  };
  ${ACCESSES}
  return { accesses, lengths, names };`,
)() as Record<string, () => string>;

describe.each(["standalone", "linear"] as const)("#10122 programs that share buffers, on %s", (target) => {
  let result: Awaited<ReturnType<typeof compile>>;
  let module: WebAssembly.Module;
  beforeAll(async () => {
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
