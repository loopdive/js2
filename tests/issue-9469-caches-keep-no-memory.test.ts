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
function extra(holder) { return holder.extra; }
// Two objects of different layout that follow each other at one address: a site that still knew the first would read the
// wrong property of the second.
function throughParent(i, swapped) {
  const parent = {};
  if (swapped) { parent.extra = i; parent.rest = -i; } else { parent.rest = -i; parent.extra = i; }
  const pair = new Pair(1, 2);
  Object.setPrototypeOf(pair, parent);
  return extra(pair);
}
export function reused(i) { return throughParent(i, i % 2 === 1); }
export function passes(count) {
  let wrong = 0;
  for (let i = 0; i < count; i++) if (throughParent(i, (i >> 4) % 2 === 1) !== i) wrong++;
  return wrong;
}
let atStart = 0;
for (let i = 0; i < 2000; i++) atStart += throughParent(i, i % 2 === 1);
export function start() { return atStart; }`;

async function run(target: "standalone" | "linear") {
  const result = await compile(PROGRAM, { fileName: "program.js", ir: true, target, skipSemanticDiagnostics: true });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const module = new WebAssembly.Module(result.binary);
  const instance = new WebAssembly.Instance(module, buildCompiledImports(result, {}) as WebAssembly.Imports);
  return { instance, api: wrapCompiledExports(result, instance) as Record<string, (value?: unknown) => unknown> };
}

function checkReused(api: Record<string, (value?: unknown) => unknown>): void {
  for (let i = 0; i < 200; i++) expect(api.reused!(i)).toBe(i);
  expect(api.passes!(9000)).toBe(0);
  expect(api.start!()).toBe(1999000);
}

it("#9469 a start while compiling leaves site caches that work on WasmGC", async () => {
  checkReused((await run("standalone")).api);
}, 60_000);

describe("#9469 a program with site caches", () => {
  let memory: WebAssembly.Memory;
  let api: Record<string, (value?: unknown) => unknown>;
  const text = "0123456789abcdef".repeat(1024);

  beforeAll(async () => {
    const program = await run("linear");
    memory = program.instance.exports[VALUE_BRIDGE_PREFIX + TEXT_MEMORY] as WebAssembly.Memory;
    api = program.api;
  }, 60_000);

  // The memory grows by 16 MB at once, so it takes many rounds to see that something stays.
  it.each<[string, number, (length: number) => unknown]>([
    ["same", 1500, () => undefined],
    ["local", 1500, (length) => length],
    ["parent", 1500, (length) => length],
    ["variable", 1500, (length) => length],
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

  it("does not use what it remembered of freed memory", () => {
    checkReused(api);
  });
});
