// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10122: the memory that programs on several threads share, and the list of who waits there.
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { sharedBytesModule } from "../src/compiler/shared-bytes-module.js";
import {
  SHARED_BYTES_IMPORT,
  SHARED_BYTES_PAGES,
  type SharedBytesFunction,
} from "../src/shared/contracts/shared-bytes.js";

type SharedBytes = Record<SharedBytesFunction, (...args: (number | bigint)[]) => number> & {
  read(address: number, size: number): bigint;
  exchange(address: number, size: number, expected: bigint, replacement: bigint): bigint;
};

const module = new WebAssembly.Module(sharedBytesModule() as BufferSource);
const newMemory = () => new WebAssembly.Memory({ initial: 1, maximum: SHARED_BYTES_PAGES, shared: true });
const attach = (memory: WebAssembly.Memory) =>
  new WebAssembly.Instance(module, { [SHARED_BYTES_IMPORT]: { memory } }).exports as unknown as SharedBytes;

/** Runs `body` with the functions as `bytes` and `args` on threads of their own, and answers what each returns. */
const onThreads = (memory: WebAssembly.Memory, count: number, body: string, ...args: number[]) =>
  Array.from({ length: count }, () => {
    const script = `
      const { workerData, parentPort } = require("node:worker_threads");
      const { module, memory, args } = workerData;
      const bytes = new WebAssembly.Instance(module, { "${SHARED_BYTES_IMPORT}": { memory } }).exports;
      parentPort.postMessage(((bytes, args) => { ${body} })(bytes, args));`;
    return new Promise((resolve, reject) => {
      const worker = new Worker(script, { eval: true, workerData: { module, memory, args } });
      worker.once("message", resolve);
      worker.once("error", reject);
    });
  });
const until = async (holds: () => boolean) => {
  while (!holds()) await new Promise((resolve) => setTimeout(resolve, 1));
};

describe("#10122 shared bytes", () => {
  it("keeps blocks apart, of any length, and grows them within their bounds", () => {
    const bytes = attach(newMemory());
    const [odd, large, last] = [bytes.allocate(3, 5), bytes.allocate(200_000, 200_000), bytes.allocate(0, 8)];
    expect([odd % 8, large % 8, last % 8]).toEqual([0, 0, 0]);
    bytes.write(large + 199_992, 8, -1n);
    expect([bytes.read(last, 8), bytes.read(odd, 4), bytes.byteLength(last), bytes.byteLength(large)]).toEqual([
      0n,
      0n,
      0,
      200_000,
    ]);
    expect([bytes.grow(odd, 5), bytes.byteLength(odd), bytes.grow(odd, 4), bytes.grow(odd, 6)]).toEqual([1, 5, 0, 0]);
    expect(bytes.maxByteLength(odd)).toBe(5);
    expect(bytes.allocate(2 ** 31 - 1, 2 ** 31 - 1)).toBe(0);
    expect(bytes.allocate(8, 8)).toBeGreaterThan(last);
  });

  it("reads, writes and exchanges elements of each size", () => {
    const bytes = attach(newMemory());
    const block = bytes.allocate(16, 16);
    for (const size of [1, 2, 4, 8]) {
      const bits = (value: bigint) => BigInt.asIntN(64, BigInt.asUintN(8 * size, value));
      bytes.write(block, 8, 0n);
      bytes.write(block + 8, 8, -1n);
      bytes.write(block, size, -2n);
      expect([bytes.read(block, size), bytes.read(block + 8, 8)]).toEqual([bits(-2n), -1n]);
      expect(bytes.exchange(block, size, bits(-2n), 7n)).toBe(bits(-2n));
      expect(bytes.exchange(block, size, bits(-2n), 9n)).toBe(7n);
      expect(bytes.read(block, 8)).toBe(7n);
    }
  });

  it("loses no addition of four threads", async () => {
    const memory = newMemory();
    const bytes = attach(memory);
    const block = bytes.allocate(8, 8);
    const add = `
      const [block] = args;
      for (let done = 0; done < 100_000; ) {
        const old = bytes.read(block, 4);
        if (bytes.exchange(block, 4, old, old + 1n) === old) done++;
      }`;
    await Promise.all(onThreads(memory, 4, add, block));
    expect(bytes.read(block, 4)).toBe(400_000n);
  });

  const WAIT = `
    const [block, limit] = args;
    const waiter = bytes.enlist(block, 4, 0n);
    if (waiter === 0) return "not-equal";
    const end = performance.now() + limit;
    for (let mail = bytes.mail(); !bytes.isWoken(waiter) && performance.now() < end; mail = bytes.mail())
      bytes.sleep(mail, end - performance.now());
    return bytes.leave(waiter) ? "ok" : "timed-out";`;

  it("wakes as many threads as it is told to, and the others time out", async () => {
    const memory = newMemory();
    const bytes = attach(memory);
    const block = bytes.allocate(8, 8);
    const waits = onThreads(memory, 4, WAIT, block, 1_500);
    let woken = 0;
    await until(() => (woken += bytes.notify(block, 2 - woken)) === 2);
    expect(bytes.notify(block + 4, Infinity)).toBe(0);
    expect((await Promise.all(waits)).sort()).toEqual(["ok", "ok", "timed-out", "timed-out"]);
    expect(bytes.notify(block, Infinity)).toBe(0);
    bytes.write(block, 4, 1n);
    expect(await Promise.all(onThreads(memory, 1, WAIT, block, 10))).toEqual(["not-equal"]);
  });

  it("copies bytes as they were before", () => {
    const bytes = attach(newMemory());
    const block = bytes.allocate(24, 24);
    bytes.write(block, 8, 0x0807060504030201n);
    bytes.copy(block + 3, block, 8);
    expect([bytes.read(block, 8), bytes.read(block + 8, 8)]).toEqual([0x0504030201030201n, 0x080706n]);
  });

  it("goes on after a wait at an address outside the memory", () => {
    const bytes = attach(newMemory());
    expect(() => bytes.enlist(2 ** 31 - 8, 4, 0n)).toThrow(WebAssembly.RuntimeError);
    const waiter = bytes.enlist(bytes.allocate(8, 8), 4, 0n);
    expect(bytes.leave(waiter)).toBe(0);
  });

  it("answers 0 where there is no room, and goes on", () => {
    const bytes = attach(newMemory());
    expect(bytes.allocate(2 ** 31 - 1, 2 ** 31 - 1)).toBe(0);
    const block = bytes.allocate(2 ** 20, 2 ** 20);
    expect([bytes.byteLength(block), bytes.read(block + 2 ** 20 - 8, 8)]).toEqual([2 ** 20, 0n]);
  });

  it("wakes in the order of the waits, and uses a record again", () => {
    const bytes = attach(newMemory());
    const block = bytes.allocate(8, 8);
    const waiters = [0, 4, 0, 0].map((place) => bytes.enlist(block + place, 4, 0n));
    const woken = () => waiters.map((waiter) => bytes.isWoken(waiter));
    expect([bytes.notify(block, 0.5), bytes.notify(block, 0)]).toEqual([1, 0]);
    expect(woken()).toEqual([1, 0, 0, 0]);
    expect([bytes.leave(waiters[2]!), bytes.mail()]).toEqual([0, 1]);
    const again = bytes.enlist(block, 4, 0n);
    expect(again).toBe(waiters[2]);
    expect(bytes.notify(block, 1)).toBe(1);
    expect(woken()).toEqual([1, 0, 0, 1]);
    expect(bytes.notify(block, Infinity)).toBe(1);
    expect(bytes.isWoken(again)).toBe(1);
    expect(bytes.notify(block + 4, Infinity)).toBe(1);
  });
});
