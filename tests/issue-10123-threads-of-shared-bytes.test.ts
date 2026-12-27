// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10123: blocks that are used again, and threads that are stopped.
import { Worker } from "node:worker_threads";
import { expect, it } from "vitest";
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

it("uses a released block again, with zeroes", () => {
  const bytes = attach(newMemory());
  const block = bytes.allocate(24, 24);
  bytes.write(block + 16, 8, -1n);
  bytes.release(block);
  // 32 bytes with the header, a power of 2. The next larger blocks do not fit there, one of the same size does.
  const others = [bytes.allocate(25, 25), bytes.allocate(24, 24)];
  expect(others[0]).toBeGreaterThan(block);
  expect(others[1]).toBe(block);
  expect([bytes.read(block + 16, 8), bytes.byteLength(block)]).toEqual([0n, 24]);
  expect(bytes.allocate(24, 24)).toBeGreaterThan(block);
  for (const other of others) bytes.release(other);
  const [odd, first, second] = [bytes.allocate(0, 0), bytes.allocate(24, 24), bytes.allocate(17, 24)];
  expect([first, bytes.byteLength(second), odd === block]).toEqual([block, 17, false]);
});

it("takes the waiters of a stopped thread out of the list, and leaves the others", () => {
  const memory = newMemory();
  const [bytes, thread] = [attach(memory), attach(memory)];
  const [record, block] = [bytes.allocate(8, 8), bytes.allocate(8, 8)];
  thread.begin(record);
  const own = [bytes, thread, bytes, thread].map((program) => program.enlist(block, 4, 0n));
  bytes.stop(record);
  expect([bytes.notify(block, Infinity), bytes.isWoken(own[0]!), bytes.isWoken(own[2]!)]).toEqual([2, 1, 1]);
  expect(() => thread.enlist(block, 4, 0n)).toThrow(WebAssembly.RuntimeError);
  expect(() => thread.allocate(8, 8)).toThrow(WebAssembly.RuntimeError);
  // The lock is free.
  expect(bytes.notify(block, 1)).toBe(0);
});

it("can stop a thread at any time", async () => {
  const memory = newMemory();
  const bytes = attach(memory);
  const block = bytes.allocate(8, 8);
  const script = `
    const { module, memory, args: [record, block] } = require("node:worker_threads").workerData;
    const bytes = new WebAssembly.Instance(module, { "${SHARED_BYTES_IMPORT}": { memory } }).exports;
    bytes.begin(record);
    for (bytes.write(block, 4, 1n); ; ) for (const waiter of [1, 2, 3].map(() => bytes.enlist(block + 4, 4, 0n))) bytes.leave(waiter);`;
  for (let round = 0; round < 30; round++) {
    const record = bytes.allocate(8, 8);
    bytes.write(block, 4, 0n);
    const worker = new Worker(script, { eval: true, workerData: { module, memory, args: [record, block] } });
    const ended = new Promise((resolve) => worker.once("error", resolve));
    while (!bytes.read(block, 4)) await new Promise((resolve) => setImmediate(resolve));
    bytes.stop(record);
    expect(bytes.notify(block + 4, Infinity)).toBe(0);
    await ended;
  }
});
