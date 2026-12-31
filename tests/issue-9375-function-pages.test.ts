// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { batchFunctionStore } from "../src/cli-function-store.js";

function disk() {
  const files = new Map<string, Uint8Array>();
  let writes = 0;
  const open = () =>
    batchFunctionStore({
      read: (key) => files.get(Buffer.from(key).toString("hex")),
      write(key, bytes) {
        files.set(Buffer.from(key).toString("hex"), Buffer.from(bytes));
        writes++;
      },
    });
  return { files, open, writes: () => writes };
}
const question = (i: number) => Buffer.from("function " + i);

it("writes at most sixteen files for thousands of small answers and only rewrites changed pages", () => {
  const cache = disk();
  const first = cache.open();
  const answer = Buffer.alloc(188);
  for (let i = 0; i < 2000; i++) {
    answer.writeUInt32LE(i);
    first.write(question(i), answer);
  }
  answer.fill(0);
  expect(cache.writes()).toBe(0);
  first.flush();
  expect(cache.writes()).toBe(16);
  const next = cache.open();
  for (let i = 0; i < 2000; i++) {
    const read = next.read(question(i))!;
    expect(Buffer.from(read).readUInt32LE()).toBe(i);
    read.fill(0);
  }
  expect(Buffer.from(next.read(question(123))!).readUInt32LE()).toBe(123);
  next.flush();
  expect(cache.writes()).toBe(16);
  next.write(question(123), Buffer.from("new"));
  next.flush();
  expect(cache.writes()).toBe(17);
  expect(cache.open().read(question(123))).toEqual(Buffer.from("new"));
});

it("discards damaged or misplaced pages and keeps large inputs separate", () => {
  const cache = disk();
  const store = cache.open();
  const large = Buffer.alloc(100_000);
  store.write(large, question(15));
  expect(cache.open().read(large)).toEqual(question(15));
  for (let i = 0; i < 100; i++) store.write(question(i), question(i));
  store.flush();
  const pages = [...cache.files].filter(([key]) => key.length < large.length);
  for (const [i, [key, bytes]] of pages.entries()) {
    if (i % 2) bytes[bytes.length - 1] = 123;
    else cache.files.set(key, pages[(i + 1) % pages.length]![1]);
  }
  const next = cache.open();
  for (let i = 0; i < 100; i++) expect(next.read(question(i))).toBeUndefined();
  expect(next.read(large)).toEqual(question(15));
});

it("bounds the stored data and tolerates competing builds losing entries without mixing answers", () => {
  const cache = disk();
  const first = cache.open();
  const second = cache.open();
  for (let i = 0; i < 200; i++) {
    const data = Buffer.alloc(40_000, i);
    (i % 2 ? first : second).write(question(i), data);
  }
  first.flush();
  second.flush();
  const next = cache.open();
  let present = 0;
  for (let i = 0; i < 200; i++) {
    const result = next.read(question(i));
    if (result) {
      expect(Buffer.from(result).equals(Buffer.alloc(40_000, i))).toBe(true);
      present++;
    }
  }
  expect(present).toBeGreaterThan(0);
  expect(present).toBeLessThan(200);
  for (const file of cache.files.values()) expect(file.length).toBeLessThanOrEqual(256 * 1024 + 32);
});
