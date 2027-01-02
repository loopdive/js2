// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, onTestFinished, vi } from "vitest";
import { StaticImage } from "../src/backend/linear/static-image.js";
import {
  fillNativeStringLiteralResources,
  reserveNativeStringLiteralResources,
} from "../src/backend/wasmgc/resources/native-string-literals.js";
import { emitBinary } from "../src/emit/binary.js";
import { HASHED_STRING_CACHE_ENTRY_FIELD } from "../src/runtime/wasmgc/values/string-layouts.js";
import { JS_STRING, JS_STRING_SLICE } from "../src/shared/contracts/quickjs-layout.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { compiledForLinearMemory } from "./helpers/linear-memory.js";
import {
  type Exports,
  I32,
  INPUT,
  instantiate,
  lower,
  reserveBodies,
  reserveRecord,
} from "./helpers/neutral-programs.js";

const words = Array.from({ length: 1060 }, (_, i) => `north|${i}|south`);

it("extends the scan to the last written literal and keeps it there after a lower write", () => {
  const module = lower("linear", (tx) => {
    const strings = reserveNativeStringLiteralResources(tx, {
      key: "words",
      utf8Storage: false,
      literals: words.map((value) => ({ value })),
    });
    const type = strings.layout.hashedStrTypeIdx;
    const piece = reserveRecord(tx, "piece", [I32]);
    const write = (index: number): NeutralInstr[] => [
      { op: "global.get", index },
      { op: "object.as", type },
      INPUT,
      { op: "record.new", type: piece },
      { op: "record.set", type, field: HASHED_STRING_CACHE_ENTRY_FIELD },
      INPUT,
    ];
    const fill = reserveBodies(tx, { low: write(0), high: write(words.length - 1) });
    tx.freezeReservations();
    fillNativeStringLiteralResources(tx, strings);
    fill();
  });
  const index = module.globals.findIndex(({ name }) => name === "__heap_textThrough");
  expect(index).toBeGreaterThanOrEqual(0);
  module.exports.push({ name: "through", desc: { kind: "global", index } });
  const { through, low, high } = instantiate(emitBinary(module)) as Exports & { through: WebAssembly.Global };
  expect(through.value).toBe(0);
  low!(1);
  const first = through.value;
  expect(first).toBeGreaterThan(0);
  high!(2);
  const last = through.value;
  expect(last).toBeGreaterThan(first);
  low!(3);
  expect(through.value).toBe(last);
});

it("updates both split memos across collections after writing the higher literal first", async () => {
  const boundary = vi.spyOn(StaticImage.prototype, "textEnd", "get");
  onTestFinished(() => boundary.mockRestore());
  const { memory, read, waste } = await compiledForLinearMemory(
    `const words = ${JSON.stringify(words)};
    let scratch = [];
    export function waste(n) { scratch = new Array(n).fill(17); return scratch.length; }
    export function read(n) {
      const parts = words[n].split("|");
      const valid = parts.length === 3 && parts[0] === "north" && parts[1] === "" + n && parts[2] === "south";
      parts[1] = "changed";
      return valid ? 1 : 0;
    }`,
    ["read", "waste"],
  );

  // Both slices must be in the prefix that the collector can skip.
  const slice = (index: number) => {
    const data = Buffer.from(memory.buffer).indexOf(Buffer.from(words[index]!, "utf16le")) - JS_STRING.size;
    expect(data).toBeGreaterThan(0);
    const address = new Uint32Array(memory.buffer).indexOf(data) * 4 - JS_STRING_SLICE.parent;
    return { index, address };
  };
  const high = slice(1041);
  const low = slice(31);
  expect(low.address).toBeGreaterThan(0);
  expect(high.address).toBeGreaterThan(low.address);
  expect(boundary.mock.results.some(({ type, value }) => type === "return" && value > high.address)).toBe(true);

  for (const { index, address } of [high, low]) {
    // Two i32s (hash and slot) and the i64 separator follow the slice.
    const at = address + JS_STRING_SLICE.size + 16;
    const entry = () => new DataView(memory.buffer).getUint32(at, true);
    waste!(100_000);
    expect(read!(index)).toBe(1);
    expect(entry()).toBe(0);
    expect(read!(index)).toBe(1);
    const before = entry();
    expect(before).toBeGreaterThan(0);

    // Four-byte elements must also cross the collection limit before the last call begins.
    for (let i = 0; i < 16; i++) waste!(120_000);
    expect(entry()).toBeGreaterThan(0);
    expect(entry()).not.toBe(before);
    expect([read!(high.index), read!(index)]).toEqual([1, 1]);
  }
});
