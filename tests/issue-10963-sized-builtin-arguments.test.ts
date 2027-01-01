// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { buildBuiltinFunctionMethodDefinition } from "../src/runtime/wasmgc/values/builtin-function-bodies.js";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";

it.each([0, 1, 3])("packs exactly %i arguments in source order without a scratch vector", (arity) => {
  const d = { vectorTypeIdx: 7, vectorArrayTypeIdx: 6, callVector: 9 };
  const get = (index: number) => ({ op: "local.get", index });
  expect(buildBuiltinFunctionMethodDefinition(d, arity)).toEqual({
    locals: [],
    body: [
      get(0),
      get(1),
      { op: "i32.const", value: arity },
      ...Array.from({ length: arity }, (_, i) => get(i + 2)),
      { op: "sequence.new_fixed", type: 6, length: arity },
      { op: "record.new", type: 7 },
      { op: "call", funcIdx: 9 },
    ],
  });
});

it.each(["linear", "standalone"] as const)(
  "keeps built-in accessor receivers, arguments and errors on %s",
  async (target) => {
    const { files, entry } = typedEntryProgram(
      `
    const size = Object.getOwnPropertyDescriptor(Map.prototype, "size").get;
    const table = new Map();
    Object.defineProperty(table, "count", { get: size });
    const proto = Object.getOwnPropertyDescriptor(Object.prototype, "__proto__");
    const box = {};
    Object.defineProperty(box, "parent", { get: proto.get, set: proto.set });
    const bad = {};
    Object.defineProperty(bad, "count", { get: size });
    export function run(n) {
      table.set(n, n);
      box.parent = table;
      if (box.parent !== table) return -1;
      box.parent = null;
      if (Object.getPrototypeOf(box) !== null) return -2;
      try { return bad.count; } catch (e) {
        return e instanceof TypeError ? table.count : -3;
      }
    }
  `,
      [{ name: "run", arity: 1 }],
    );
    const result = await compileMulti(files, entry, {
      allowJs: true,
      target,
      emitWat: false,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const module = await WebAssembly.compile(result.binary as BufferSource);
    const { exports } = await WebAssembly.instantiate(module, {});
    const run = exports.run as (n: number) => number;
    for (let i = 0; i < 17; i++) expect(run(i)).toBe(i + 1);
    expect(run(2)).toBe(17);
  },
  180_000,
);
