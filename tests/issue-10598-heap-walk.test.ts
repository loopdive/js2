// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { SMALL_INTEGER, type NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import {
  constant,
  I32,
  INPUT,
  instantiate,
  lower,
  nullable,
  reserveBodies,
  reserveRecord,
} from "./helpers/neutral-programs.js";

// Five MiB of garbage before two arrays. A copy fits in twelve MiB. In six only the compactor has room.
// Each array's final slot is the only path to a box. A negative immediate shares the tagged array.
it.each([6, 12])("keeps typed and tagged references through collections with a %i MiB heap", (mb) => {
  const mod = lower("linear", (tx) => {
    const box = reserveRecord(tx, "box", [I32]);
    const array = (name: string, element: typeof I32) =>
      tx.reserveType(name, { kind: "array", name, element, mutable: true }).typeIndex;
    const words = array("words", I32);
    const typed = array("typed", nullable(box));
    const tagged = array("tagged", { kind: "anyref" });
    const pair = reserveRecord(tx, "pair", [nullable(typed), { kind: "anyref" }]);
    const waste = tx.reserveGlobal("waste", "waste", nullable(words), true);
    const kept = tx.reserveGlobal("kept", "kept", nullable(pair), true);
    const read = (field: number, type: number, i: number): NeutralInstr[] => [
      { op: "global.get", index: 1 },
      { op: "record.get", type: pair, field },
      { op: "object.as", type },
      constant(i),
      { op: "sequence.get", type },
    ];
    const value: NeutralInstr[] = [
      { op: "object.as", type: box },
      { op: "record.get", type: box, field: 0 },
    ];
    const fill = reserveBodies(tx, {
      save: [
        constant(5 * 2 ** 18),
        { op: "sequence.new_default", type: words },
        { op: "global.set", index: 0 },
        { op: "object.null", type: words },
        { op: "global.set", index: 0 },
        { op: "object.null", type: box },
        INPUT,
        { op: "record.new", type: box },
        { op: "sequence.new_fixed", type: typed, length: 2 },
        constant(-13),
        { op: "integer.box" },
        INPUT,
        constant(3),
        { op: "i32.mul" },
        { op: "record.new", type: box },
        { op: "sequence.new_fixed", type: tagged, length: 2 },
        { op: "record.new", type: pair },
        { op: "global.set", index: 1 },
        INPUT,
      ],
      typed: [...read(0, typed, 1), ...value],
      tagged: [...read(1, tagged, 1), ...value],
      immediate: [...read(1, tagged, 0), { op: "object.as", type: SMALL_INTEGER }, { op: "integer.unbox" }],
    });
    tx.freezeReservations();
    tx.fillGlobal(waste, [{ op: "object.null", type: words }]);
    tx.fillGlobal(kept, [{ op: "object.null", type: pair }]);
    fill();
  });
  mod.memories[0] = { min: mb * 16, max: mb * 16 };
  const api = instantiate(emitBinary(mod));
  for (const n of [7, 29, 101, 311]) {
    api.save!(n);
    expect([api.typed!(0), api.tagged!(0), api.immediate!(0)]).toEqual([n, 3 * n, -13]);
  }
});
