// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { it, expect } from "vitest";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import type { NeutralInstr as Op } from "../src/wasm/model/neutral-instructions.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import { BACKENDS, run, lower, I32, INPUT, constant, nullable } from "./helpers/neutral-programs.js";

function globals(tx: PhysicalModuleReservations) {
  function record(name: string, types: ValType[], superTypeIdx = -1) {
    return tx.reserveType(name, {
      kind: "struct",
      name,
      superTypeIdx,
      fields: types.map((type, i) => ({ name: "f" + i, type, mutable: true })),
    }).typeIndex;
  }
  const base = record("base", [I32]);
  const child = record("child", [I32, I32], base);
  const sibling = record("sibling", [I32, { kind: "i64" }], base);
  const array = tx.reserveType("array", { kind: "array", name: "array", element: I32, mutable: true }).typeIndex;
  const fixed = tx.reserveGlobal("fixed", "fixed", nullable(base), false);
  const changing = tx.reserveGlobal("changing", "changing", nullable(base), true);
  const empty = tx.reserveGlobal("empty", "empty", nullable(base), false);
  const items = tx.reserveGlobal("items", "items", { kind: "anyref" }, false);
  const from = (index: number): Op => ({ op: "global.get", index });
  const cast: Op = { op: "object.as", type: child };
  const read: Op = { op: "record.get", type: child, field: 1 };
  const bodies: Record<string, Op[]> = {
    direct: [from(0), cast, read],
    write: [from(0), cast, INPUT, { op: "record.set", type: child, field: 1 }, from(0), cast, read],
    other: [from(0), { op: "object.is", type: sibling }],
    wrong: [from(0), { op: "object.as", type: sibling }, { op: "record.get", type: sibling, field: 0 }],
    current: [from(1), cast, read],
    replace: [
      constant(3),
      { op: "i64.const", value: 4n },
      { op: "record.new", type: sibling },
      { op: "global.set", index: 1 },
      from(1),
      { op: "object.is", type: child },
    ],
    isEmpty: [from(2), { op: "object.is_null" }],
    length: [from(3), { op: "object.as", type: array }, { op: "sequence.length" }],
    nullRead: [from(2), cast, read],
  };
  const functions = Object.entries(bodies).map(([name, body]) => ({
    name,
    body,
    f: tx.reserveFunction("fn:" + name, name, { params: [I32], results: [I32] }),
  }));
  tx.freezeReservations();
  tx.fillGlobal(fixed, [constant(9), constant(11), { op: "record.new", type: child }]);
  tx.fillGlobal(changing, [constant(3), constant(7), { op: "record.new", type: child }]);
  tx.fillGlobal(empty, [{ op: "object.null", type: base }]);
  tx.fillGlobal(items, [constant(3), { op: "sequence.new_default", type: array }]);
  for (const { f, name, body } of functions) {
    tx.defineExport("export:" + name, name, f);
    tx.fillFunction(f, { locals: [], body });
  }
}
it.each(BACKENDS)("keeps mutable fields, nulls and replaced globals observable on %s", (backend) => {
  const e = run(backend, globals);
  expect(e.direct!(0)).toBe(11);
  expect(e.write!(39)).toBe(39);
  expect(e.direct!(0)).toBe(39);
  expect(e.other!(0)).toBe(0);
  expect(() => e.wrong!(0)).toThrow(WebAssembly.RuntimeError);
  expect(e.isEmpty!(0)).toBe(1);
  expect(e.length!(0)).toBe(3);
  expect(() => e.nullRead!(0)).toThrow(WebAssembly.RuntimeError);
  expect(e.current!(0)).toBe(7);
  expect(e.replace!(0)).toBe(0);
  expect(() => e.current!(0)).toThrow(WebAssembly.RuntimeError);
});
it("reads just the field from a widened immutable global, but checks a replaceable one", () => {
  const mod = lower("linear", globals);
  function countOp(name: string, op: "i32.load" | "unreachable") {
    let count = 0;
    walkInstructions(mod.functions.find((f) => f.name === name)!.body, (i) => {
      if (i.op === op) count++;
    });
    return count;
  }
  expect(countOp("length", "i32.load")).toBe(1);
  expect(countOp("length", "unreachable")).toBe(0);
  expect(countOp("direct", "i32.load")).toBe(1);
  expect(countOp("current", "i32.load")).toBeGreaterThan(1);
});
