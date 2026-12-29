// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { KEPT_INDEX_TEXT_COUNT } from "../src/runtime/wasmgc/values/string-index-key-body.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { lastEmitted } from "./helpers/emitted-module.js";

it("answers the same string for a small index every time", async () => {
  const spy = vi.spyOn(emitter, "emitBinary");
  const result = await compileAfterRpc('var out = [1].hasOwnProperty("7");', runnerOptions());
  expect(result.errors).toEqual([]);
  const mod = structuredClone(lastEmitted(spy)!);
  spy.mockRestore();
  const index = mod.functions.findIndex(({ name }) => name.endsWith(":array-index-key"));
  mod.exports.push({ name: "key", desc: { kind: "func", index } });
  const literals: string[] = [];
  mod.globals.forEach(({ name }, index) => {
    if (!name?.startsWith("__strlit_")) return;
    literals.push(name);
    mod.exports.push({ name, desc: { kind: "global", index } });
  });
  const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
  const instance = new WebAssembly.Instance(wasm);
  const { key } = instance.exports as { key: (index: number) => unknown };
  // A failing comparison of the strings themselves would print them, which only the program can read.
  const pooled = (index: number) => Object.is(key(index), key(index));
  expect([0, KEPT_INDEX_TEXT_COUNT - 1, KEPT_INDEX_TEXT_COUNT, 4294967294].map(pooled)).toEqual([
    true,
    true,
    false,
    false,
  ]);
  expect(literals.some((name) => Object.is((instance.exports[name] as WebAssembly.Global).value, key(7)))).toBe(true);
  expect(Object.is(key(0), key(1))).toBe(false);
});
