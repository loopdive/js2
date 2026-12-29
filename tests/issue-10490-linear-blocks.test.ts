// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  BACKENDS,
  constant,
  EMPTY,
  I32,
  INPUT,
  instantiate,
  lower,
  nullable,
  reserveBodies,
  reserveRecord,
  run,
} from "./helpers/neutral-programs.js";

function build(tx: PhysicalModuleReservations) {
  const cell = reserveRecord(tx, "cell", [I32]);
  const list = tx.reserveType("list", {
    kind: "array",
    name: "list",
    element: nullable(cell),
    mutable: true,
  }).typeIndex;
  const owner = reserveRecord(tx, "owner", [nullable(list)]);
  const make: NeutralInstr = { op: "record.new", type: cell };
  const item: NeutralInstr = { op: "record.get", type: cell, field: 0 };
  const pair: NeutralInstr[] = [INPUT, make, constant(7), make, { op: "sequence.new_fixed", type: list, length: 2 }];
  const loop = (body: NeutralInstr[]): NeutralInstr[] => [
    { op: "loop", blockType: EMPTY, body: [...body, { op: "return" }] },
    { op: "unreachable" },
  ];
  const read = (index: number): NeutralInstr[] => [
    ...pair,
    { op: "record.new", type: owner },
    { op: "record.get", type: owner, field: 0 },
    constant(index),
    { op: "sequence.get", type: list },
    item,
  ];
  const sized = (size: NeutralInstr) =>
    loop([
      INPUT,
      make,
      size,
      { op: "sequence.new_default", type: list },
      { op: "sequence.length" },
      { op: "local.set", index: 1 },
      item,
      { op: "local.get", index: 1 },
      { op: "i32.add" },
    ]);
  const other = tx.reserveFunction("other", "other", { params: [], results: [] });
  const separated = (middle: NeutralInstr[]) =>
    loop([
      INPUT,
      make,
      ...middle,
      INPUT,
      make,
      item,
      { op: "local.set", index: 1 },
      item,
      { op: "local.get", index: 1 },
      { op: "i32.add" },
    ]);
  const fill = reserveBodies(
    tx,
    {
      first: loop(read(0)),
      second: loop(read(1)),
      single: read(1),
      dynamic: sized(INPUT),
      short: sized(constant(0)),
      large: sized(constant(16376)),
      // 16 bytes for the cell, 8 bytes of sequence header, 4 per reference.
      fullPage: sized(constant(16378)),
      overPage: sized(constant(16384)),
      invalid: sized(constant(-1)),
      branch: separated([INPUT, { op: "if", blockType: EMPTY, then: [], else: [] }]),
      call: separated([{ op: "call", funcIdx: other.handle }]),
    },
    [I32],
  );
  tx.freezeReservations();
  tx.fillFunction(other, { locals: [], body: [] });
  fill();
}

it.each(BACKENDS)("keeps both entries and the owner distinct on %s", (backend) => {
  const api = run(backend, build);
  for (const n of [0, 1, 13, 32769]) {
    expect(api.first!(n)).toBe(n);
    expect(api.second!(n)).toBe(7);
    expect(api.single!(n)).toBe(7);
    expect(api.call!(n)).toBe(2 * n);
    expect(api.branch!(n)).toBe(2 * n);
    expect(api.short!(n)).toBe(n);
    expect(api.large!(n)).toBe(n + 16376);
    expect(api.fullPage!(n)).toBe(n + 16378);
    expect(api.overPage!(n)).toBe(n + 16384);
    expect(api.dynamic!(n)).toBe(2 * n);
  }
  expect(() => api.invalid!(0)).toThrow(WebAssembly.RuntimeError);
  expect(() => api.dynamic!(-1)).toThrow(WebAssembly.RuntimeError);
});

it("reserves adjacent blocks only within straight-line loop code", () => {
  const mod = lower("linear", build);
  function calls(name: string) {
    const names: string[] = [];
    walkInstructionDag(mod.functions.find((f) => f.name === name)!.body, (i) => {
      if (i.op === "call") names.push(mod.functions[i.funcIdx]!.name);
    });
    return names.filter((n) => n === "__alloc" || n.startsWith("__init_"));
  }
  expect(calls("first")).toEqual(["__alloc", ...Array(4).fill(expect.stringMatching(/^__init_/))]);
  for (const name of ["short", "large"]) expect(calls(name)).toHaveLength(3);
  for (const name of ["single", "call", "branch", "dynamic", "invalid", "fullPage", "overPage"])
    expect(calls(name)).toEqual([]);
});

it("grows memory by the same pages as two separate allocations", () => {
  function growth(name: string) {
    const api = run("linear", build);
    const memory = api.memory as unknown as WebAssembly.Memory;
    const before = memory.buffer.byteLength;
    expect(api[name]!(16376)).toBe(32752);
    return memory.buffer.byteLength - before;
  }
  const grown = growth("large");
  expect(grown).toBeGreaterThan(0);
  expect(grown).toEqual(growth("dynamic"));
});

it("traps on failed growth and can still construct a smaller object afterwards", () => {
  const mod = lower("linear", build);
  mod.memories = [{ min: 1, max: 1 }];
  const api = instantiate(emitBinary(mod));
  for (const name of ["large", "dynamic"]) {
    expect(() => api[name]!(16376)).toThrow(WebAssembly.RuntimeError);
    expect(api.first!(42)).toBe(42);
    expect(api.second!(42)).toBe(7);
  }
});
