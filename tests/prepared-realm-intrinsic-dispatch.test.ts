// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import { buildSourceObjectIntrinsicDefinition } from "../src/runtime/wasmgc/values/source-object-bodies.js";
import type { Instr } from "../src/wasm/model/instructions.js";

function fixture(selectors: number[]) {
  const values = selectors.map((selector, index) => ({
    selector,
    value: [{ op: "local.get", index: index + 1 }] satisfies Instr[],
  }));
  const definition = buildSourceObjectIntrinsicDefinition({ values });
  const module = createEmptyModule();
  const external = { kind: "externref" } as const;
  module.types.push({
    kind: "func",
    name: "select",
    params: [{ kind: "i32" }, ...selectors.map(() => external)],
    results: [external],
  });
  module.functions.push({ name: "select", typeIdx: 0, exported: true, ...definition });
  module.exports.push({ name: "select", desc: { kind: "func", index: 0 } });
  const bytes = Uint8Array.from(emitBinary(module));
  const select = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports.select as (
    key: number,
    ...args: object[]
  ) => object;
  const objects = selectors.map(() => ({}));
  return { definition, select: (key: number) => select(key, ...objects), objects };
}

it("returns the selected realm value and traps holes and out-of-range selectors", () => {
  const { definition, select, objects } = fixture([104, 100, 103, 105, 103]);
  expect(definition.body[0]?.op).toBe("block");
  for (const [index, selector] of [104, 100, 103, 105].entries()) expect(select(selector)).toBe(objects[index]);
  for (const unheld of [-1, 0, 99, 101, 102, 106, 0x7fffffff, -0x80000000]) {
    expect(() => select(unheld)).toThrow(WebAssembly.RuntimeError);
  }
});

it("retains small and sparse comparisons and bounds table nesting", () => {
  for (const selectors of [[], [17], [9, 10, 11], [1, 7, 42, 0x7fffffff], Array.from({ length: 257 }, (_, i) => i)]) {
    const { definition, select, objects } = fixture(selectors);
    expect(definition.body[0]?.op).toBe(selectors.length ? "local.get" : "unreachable");
    for (const selector of selectors) expect(select(selector)).toBe(objects[selectors.indexOf(selector)]);
    expect(() => select(-1)).toThrow(WebAssembly.RuntimeError);
  }
});
