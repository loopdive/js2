// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9469: what a property site remembers does not keep the memory of a call, and is not used once that memory is gone.
import { beforeAll, describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { TEXT_MEMORY } from "../src/shared/contracts/text-copy-abi.js";
import { VALUE_BRIDGE_PREFIX } from "../src/shared/contracts/value-bridge-abi.js";

// A constructor with two fields that a kept array makes last brings the records, and with them the site caches.
const PROGRAM = `
class Pair { constructor(a, b) { this.a = a; this.b = b; } }
const limits = { longest: 5 };
const kept = [new Pair(1, limits.longest)];
let last;
export function longest() { return kept[0].b + limits.longest; }
export function same(text) { return text; }
export function local(text) {
  class Point { constructor() { this.x = 1; this.y = 2; } size() { return text.length; } }
  return new Point().size();
}
export function parent(text) {
  const pair = new Pair(1, 2);
  Object.setPrototypeOf(pair, { text });
  return pair.text.length;
}
export function variable(text) {
  last = { length: text.length };
  const { length } = last;
  last = undefined;
  return length;
}
export function passes(text) {
  let sum = 0;
  for (let i = 0; i < 40; i++) {
    class Point { constructor() { this.x = i; this.y = text + i; } size() { return this.y.length; } }
    sum += new Point().size() + limits.longest;
  }
  return sum;
}`;

describe("#9469 a program with site caches", () => {
  let memory: WebAssembly.Memory;
  let api: Record<string, (value?: unknown) => unknown>;
  const text = "0123456789abcdef".repeat(1024);

  beforeAll(async () => {
    const result = await compile(PROGRAM, {
      fileName: "program.js",
      ir: true,
      target: "linear",
      skipSemanticDiagnostics: true,
    });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    const instance = new WebAssembly.Instance(
      new WebAssembly.Module(result.binary),
      buildCompiledImports(result, {}) as WebAssembly.Imports,
    );
    memory = instance.exports[VALUE_BRIDGE_PREFIX + TEXT_MEMORY] as WebAssembly.Memory;
    api = wrapCompiledExports(result, instance) as typeof api;
  }, 60_000);

  // The memory grows by 16 MB at once, so it takes many rounds to see that something stays.
  it.each<[string, number, (length: number) => unknown]>([
    ["same", 1500, () => undefined],
    ["local", 1500, (length) => length],
    ["parent", 1500, (length) => length],
    ["variable", 1500, (length) => length],
    ["passes", 60, (length) => 40 * (length + 5) + 70],
  ])("%s gives back its memory", (name, rounds, answer) => {
    let size = 0;
    for (let round = 0; round < rounds; round++) {
      if (round === 10) size = memory.buffer.byteLength;
      const given = text + round;
      expect(api[name]!(given)).toBe(answer(given.length) ?? given);
    }
    expect(memory.buffer.byteLength).toBe(size);
    expect(api.longest!()).toBe(10);
  });
});
