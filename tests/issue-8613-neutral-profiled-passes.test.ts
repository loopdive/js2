// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import type { ValType } from "../src/wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { BACKENDS, constant, I32, INPUT, nullable, run } from "./helpers/neutral-programs.js";

const HELD = 1;
const ANY: ValType = { kind: "anyref" };

describe("#8613 what the profiled passes write runs on both backends", () => {
  /** `f(n)` answers `body`, whose variable starts with a record that holds `n`, or with null when `n` is zero. */
  const program = (held: (box: number) => ValType, body: (box: number, orNull: NeutralInstr[]) => NeutralInstr[]) =>
    BACKENDS.map((backend) => {
      const { f } = run(backend, (tx: PhysicalModuleReservations): void => {
        const fields = [{ name: "value", type: I32, mutable: true }];
        const box = tx.reserveType("box", { kind: "struct", name: "box", superTypeIdx: -1, fields }).typeIndex;
        const f = tx.reserveFunction("f", "f", { params: [I32], results: [I32] });
        tx.freezeReservations();
        tx.defineExport("export:f", "f", f);
        const orNull: NeutralInstr[] = [
          INPUT,
          {
            op: "if",
            blockType: { kind: "val", type: held(box) },
            then: [INPUT, { op: "record.new", type: box }],
            else: [{ op: "object.null", type: box }],
          },
        ];
        tx.fillFunction(f, { locals: [{ name: "held", type: held(box) }], body: body(box, orNull) });
      });
      return [0, 1, 41].map((input) => f!(input));
    });

  it.each<[string, (box: number) => ValType]>([
    ["an address", nullable],
    ["a value", () => ANY],
  ])("a branch takes %s along unless it is null", (_name, held) => {
    const answers = program(held, (box, orNull) => [
      {
        op: "block",
        blockType: { kind: "val", type: held(box) },
        body: [...orNull, { op: "br_on_non_null", depth: 0 }, constant(-1), { op: "return" }],
      },
      { op: "object.as", type: box },
      { op: "record.get", type: box, field: 0 },
    ]);
    expect(answers).toEqual([
      [-1, 1, 41],
      [-1, 1, 41],
    ]);
  });

  it("null passes the nullable test of an object that can be compared", () => {
    const answers = program(
      () => ANY,
      (_box, orNull) => [...orNull, { op: "object.is", type: COMPARABLE_OBJECT, nullable: true }],
    );
    expect(answers).toEqual([
      [1, 1, 1],
      [1, 1, 1],
    ]);
  });

  it("a variable declared without null is written before it is read", () => {
    const answers = program(
      (typeIdx) => ({ kind: "ref", typeIdx }),
      (box) => [
        INPUT,
        { op: "record.new", type: box },
        { op: "local.set", index: HELD },
        { op: "local.get", index: HELD },
        { op: "record.get", type: box, field: 0 },
      ],
    );
    expect(answers).toEqual([
      [0, 1, 41],
      [0, 1, 41],
    ]);
  });
});
