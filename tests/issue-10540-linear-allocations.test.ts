// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  BACKENDS,
  constant,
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
  const owner = reserveRecord(tx, "owner", [I32, nullable(cell)]);
  const wrapper = reserveRecord(tx, "wrapper", [nullable(owner)]);
  const padding = tx.reserveType("padding", { kind: "array", name: "padding", element: I32, mutable: true }).typeIndex;
  const barrier = tx.reserveFunction("barrier", "barrier", { params: [], results: [] });
  const repeat = (count: number, mode: "pair" | "apart" | "triple" = "pair"): NeutralInstr[] => {
    const body: NeutralInstr[] = [INPUT, { op: "sequence.new_default", type: padding }, { op: "drop" }, constant(0)];
    for (let i = 1; i <= count; i++) {
      body.push(constant(i), INPUT, { op: "record.new", type: cell }, { op: "local.tee", index: 1 });
      if (mode === "apart") body.push({ op: "call", funcIdx: barrier.handle });
      body.push({ op: "record.new", type: owner });
      if (mode === "triple")
        body.push(
          { op: "local.tee", index: 2 },
          { op: "record.new", type: wrapper },
          { op: "record.get", type: wrapper, field: 0 },
        );
      body.push(
        { op: "local.set", index: 2 },
        // Update the inner record through the local and read it through its owner.
        { op: "local.get", index: 1 },
        INPUT,
        constant(i),
        { op: "i32.add" },
        { op: "record.set", type: cell, field: 0 },
        { op: "local.get", index: 2 },
        { op: "record.get", type: owner, field: 1 },
        { op: "record.get", type: cell, field: 0 },
        { op: "local.get", index: 2 },
        { op: "record.get", type: owner, field: 0 },
        { op: "i32.add" },
        { op: "i32.add" },
      );
    }
    return body;
  };
  const nested: NeutralInstr[] = [
    INPUT,
    { op: "if", blockType: { kind: "val", type: I32 }, then: repeat(12, "triple"), else: repeat(4) },
  ];
  const fill = reserveBodies(tx, { many: repeat(12), small: repeat(4), apart: repeat(12, "apart"), nested }, [
    nullable(cell),
    nullable(owner),
  ]);
  tx.freezeReservations();
  tx.fillFunction(barrier, { locals: [], body: [] });
  fill();
}

it.each(BACKENDS)("preserves the two references and writes through their aliases on %s", (backend) => {
  const api = run(backend, build);
  for (const n of [0, 1, 23, 16372, 32768]) {
    expect(api.many!(n)).toBe(n * 12 + 156);
    expect(api.apart!(n)).toBe(n * 12 + 156);
    expect(api.small!(n)).toBe(n * 4 + 20);
    expect(api.nested!(n)).toBe(n ? n * 12 + 156 : 20);
  }
});

it("uses one shared constructor in large straight-line factories and respects calls", () => {
  const mod = lower("linear", build);
  const pairs = mod.functions.filter((f) => f.name.startsWith("__pair_"));
  expect(pairs).toHaveLength(1);
  const index = mod.functions.indexOf(pairs[0]!);
  function calls(name: string) {
    let count = 0;
    walkInstructionDag(mod.functions.find((f) => f.name === name)!.body, (i) => {
      if (i.op === "call" && i.funcIdx === index) count++;
    });
    return count;
  }
  expect(calls("many")).toBe(12);
  expect(calls("nested")).toBe(12);
  expect(calls("apart")).toBe(0);
  expect(calls("small")).toBe(0);
});

it("grows by the same pages when the first record fits and the second needs more memory", () => {
  function growth(name: string) {
    const api = run("linear", build);
    const memory = api.memory as unknown as WebAssembly.Memory;
    const before = memory.buffer.byteLength;
    expect(api[name]!(16372)).toBe(16372 * 12 + 156);
    return memory.buffer.byteLength - before;
  }
  const bytes = growth("many");
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBe(growth("apart"));
});

it("leaves exactly the first record written when the second allocation traps", () => {
  const mod = lower("linear", build);
  mod.memories = [{ min: 1, max: 1 }];
  mod.exports.push({ name: "memory", desc: { kind: "memory", index: 0 } });
  const binary = emitBinary(mod);
  const after = (name: string) => {
    const api = instantiate(binary);
    expect(() => api[name]!(16372)).toThrow(WebAssembly.RuntimeError);
    const memory = api.memory as unknown as WebAssembly.Memory;
    return new Uint32Array(memory.buffer).slice(-8);
  };
  const apart = after("apart");
  expect(apart).toContain(16372);
  expect(after("many")).toEqual(apart);
});
