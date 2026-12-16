// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { nativeStringLiteralHash } from "../src/runtime/wasmgc/values/string-literal-bodies.js";
import { KEY_TEXTS, objectLookupRuntime, type ObjectLookupRuntime } from "./helpers/native-object-access-fixture.js";

it("rejects a stored rope of a different length before flattening", () => {
  const { module, flatten, pack } = objectLookupRuntime();
  const probe = structuredClone(module);
  probe.exports.push({ name: "keyEquals", desc: { kind: "func", index: pack.keyEquals.handle } });
  // Make flattening a non-flat key observable. A same-length rope is the positive control.
  const fn = probe.functions[module.functions.indexOf(flatten.flatten.object)]!;
  fn.body = [
    { op: "local.get", index: 0 },
    { op: "ref.test", typeIdx: flatten.stringPack.layout.consStrTypeIdx },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
    ...fn.body,
  ];
  const instance = new WebAssembly.Instance(new WebAssembly.Module(emitBinary(probe)), { control: { method0() {} } });
  const api = instance.exports as unknown as ObjectLookupRuntime & {
    key0(): object;
    key3(): object;
    keyEquals(stored: object, isSymbol: number, symbolId: number, flat: object | null): number;
  };
  expect(api.keyEquals(api.ropeAB(), 0, 0, api.key0())).toBe(0);
  expect(() => api.keyEquals(api.ropeAB(), 0, 0, api.key3())).toThrow(WebAssembly.RuntimeError);
});

it("checks stored representations and contents during ordinary lookup", () => {
  const { runtime: r } = objectLookupRuntime();
  const literal = (text: string) => r.key(KEY_TEXTS.indexOf(text));
  const has = (stored: object, search: object) => {
    const object = r.make(null, 128);
    // Force both keys into the probed slot, even when their full hashes differ.
    r.putAt(object, stored, null, 7, null, r.hash(search) & 7);
    return r.has(object, search);
  };
  for (const stored of [r.flatAB(), r.sliceAB(), r.ropeAB()]) {
    expect(has(stored, literal("ab"))).toBe(1);
    expect(has(stored, literal(""))).toBe(0);
    expect(has(stored, literal("😀"))).toBe(0); // "ab" and "😀" both have two code units.
    expect(has(stored, r.symbol(0))).toBe(0);
  }
  expect(has(literal(""), literal(""))).toBe(1);
  expect(has(literal(""), literal("ab"))).toBe(0);
  expect(has(r.symbol(0), literal(""))).toBe(0);
  expect(has(r.symbol(0), r.symbol(0))).toBe(1);
  expect(has(r.symbol(0), r.symbol(8))).toBe(0);
  expect(nativeStringLiteralHash("1fuolpc")).toBe(nativeStringLiteralHash("0egfk4u"));
  expect(has(literal("1fuolpc"), literal("0egfk4u"))).toBe(0);
});
