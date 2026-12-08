// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import {
  builtinFunctionFixture,
  builtinRequirements,
  completeBuiltinFunctionFixture,
} from "./helpers/native-builtin-functions.js";

it("reads owned extensibility bits and rejects another realm's incomplete object", () => {
  const requirements = builtinRequirements();
  const f = builtinFunctionFixture(false, true, undefined, false, {
    ...requirements,
    intrinsics: requirements.intrinsics.map((entry) => ({ ...entry, identityOnly: true })),
    objects: [{ id: "%GlobalObject%", prototype: "object-prototype", properties: [], identityOnly: true }],
  });
  completeBuiltinFunctionFixture(f);
  const kernel = f.kernel!;
  for (const [name, slot] of Object.entries({
    query: kernel.functions.isExtensible,
    prevent: kernel.functions.preventExtensions,
    keys: kernel.functions.ownKeys,
    localFunction: kernel.entries[0]!.getter,
    frozenFunction: kernel.entries[1]!.getter,
    globalObject: kernel.objects[0]!.global,
  }))
    f.tx.defineExport("test:" + name, name, slot);
  f.tx.seal();
  const wasm = new WebAssembly.Module(emitBinary(f.module) as BufferSource);
  type Exports = {
    query(value: unknown): number;
    prevent(value: unknown): number;
    keys(value: unknown): unknown;
    localFunction(): object;
    frozenFunction(): object;
    globalObject: WebAssembly.Global;
  };
  const local = new WebAssembly.Instance(wasm).exports as unknown as Exports;
  const other = new WebAssembly.Instance(wasm).exports as unknown as Exports;
  expect(local.query(local.localFunction())).toBe(1);
  expect(local.query(local.frozenFunction())).toBe(0);
  expect(local.query(local.globalObject.value)).toBe(1);
  expect(other.query(other.localFunction())).toBe(1);
  expect(() => local.query(other.globalObject.value)).toThrow(WebAssembly.RuntimeError);
  expect(() => local.query(other.localFunction())).toThrow(WebAssembly.Exception);
  expect(() => local.keys(local.globalObject.value)).toThrow(WebAssembly.RuntimeError);
  expect(() => local.prevent(local.globalObject.value)).toThrow(WebAssembly.RuntimeError);
});
