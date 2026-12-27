// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10191) Linear memory frees what is no longer in use although there is no room to copy what is.
import { describe, expect, it } from "vitest";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { WithMemory } from "./helpers/linear-memory.js";
import {
  constant,
  EMPTY,
  I32,
  INPUT,
  nullable,
  reserveBodies,
  reserveRecord,
  run,
} from "./helpers/neutral-programs.js";

const ANY: ValType = { kind: "anyref" };
const MEGABYTE = 2 ** 20;

/**
 * `keep(n)` puts a box in front of a list: the number, the box before, and a sequence of `n` zeros. `waste(n)` leaves such
 * a sequence behind. `sum(0)` adds up the numbers of the newest four boxes. Nothing writes the zeros, so that most of a
 * large sequence takes addresses, but no memory of the machine.
 *
 * `work(n)` has `n` passes, and each leaves 5 MB behind. The first one then makes a box with 100 MB, which a local variable
 * keeps, and one that the newest box of the list keeps. In the end it adds up the numbers in the two.
 */
function program(): WithMemory {
  return run("linear", (tx) => {
    const zeros = tx.reserveType("zeros", { kind: "array", name: "zeros", element: I32, mutable: true }).typeIndex;
    const box = reserveRecord(tx, "box", [I32, ANY, nullable(zeros)]);
    const list = tx.reserveGlobal("list", "list", nullable(box), true);
    const wasted = tx.reserveGlobal("wasted", "wasted", nullable(zeros), true);
    const read: NeutralInstr = { op: "global.get", index: 0 };
    const newZeros: NeutralInstr[] = [INPUT, { op: "sequence.new_default", type: zeros }];
    const before: NeutralInstr[] = [
      { op: "record.get", type: box, field: 1 },
      { op: "object.as", type: box },
    ];
    const number = (index: number): NeutralInstr[] => [
      ...[read, ...Array.from({ length: index }, () => before).flat()],
      { op: "record.get", type: box, field: 0 },
    ];
    const zerosOf = (n: number): NeutralInstr[] => [constant(n), { op: "sequence.new_default", type: zeros }];
    const boxOf = (value: NeutralInstr, content: NeutralInstr[]): NeutralInstr[] => [
      ...[value, read, ...content],
      { op: "record.new", type: box },
    ];
    const [pass, held] = [1, 2];
    const count: NeutralInstr = { op: "local.get", index: pass };
    const work: NeutralInstr[] = [
      {
        op: "loop",
        ofProgram: true,
        blockType: EMPTY,
        body: [
          ...[...zerosOf((5 * MEGABYTE) / 4), { op: "global.set", index: 1 } as const],
          ...[count, { op: "i32.eqz" } as const],
          {
            op: "if",
            blockType: EMPTY,
            then: [
              ...[...boxOf(constant(7), zerosOf(25 * MEGABYTE)), { op: "local.set", index: held } as const],
              ...[read, ...boxOf(constant(8), zerosOf(0)), { op: "record.set", type: box, field: 1 } as const],
            ],
          },
          ...[count, constant(1), { op: "i32.add" } as const, { op: "local.tee", index: pass } as const],
          ...[INPUT, { op: "i32.lt_s" } as const, { op: "br_if", depth: 0 } as const],
        ],
      },
      ...[...number(1), { op: "local.get", index: held } as const, { op: "record.get", type: box, field: 0 } as const],
      { op: "i32.add" },
    ];
    const bodies = {
      work,
      keep: [INPUT, read, ...newZeros, { op: "record.new", type: box }, { op: "global.set", index: 0 }, INPUT],
      waste: [...newZeros, { op: "global.set", index: 1 }, INPUT],
      sum: [...number(0), ...[1, 2, 3].flatMap((index) => [...number(index), { op: "i32.add" } as const])],
    };
    const fill = reserveBodies(tx, bodies, [I32, nullable(box)]);
    tx.freezeReservations();
    tx.fillGlobal(list, [{ op: "object.null", type: box }]);
    tx.fillGlobal(wasted, [{ op: "object.null", type: zeros }]);
    fill();
  }) as WithMemory;
}

describe("#10191 a heap of which more than half is in use", () => {
  it("still lets go of the rest, and what is in use moves together", () => {
    const { keep, waste, sum } = program();
    const gigabyte = 256 * MEGABYTE;
    for (let i = 0; i < 3; i++) keep!(gigabyte);
    waste!(25 * MEGABYTE);
    keep!(5);
    // All of them would take 5 GB more.
    for (let i = 0; i < 50; i++) waste!(25 * MEGABYTE);
    expect(sum!(0)).toBe(3 * gigabyte + 5);
  });

  it("needs no memory for copies of it", () => {
    const { keep, waste, sum, memory } = program();
    waste!(1);
    for (const n of [100, 101, 102, 103]) keep!(n * MEGABYTE);
    for (let i = 0; i < 60; i++) waste!(25 * MEGABYTE);
    expect(sum!(0)).toBe(406 * MEGABYTE);
    // 1.6 GB in use, and the heap grows by a third of what is left before it is looked at.
    expect(memory.buffer.byteLength).toBeLessThan(2600 * MEGABYTE);
  });

  it("collects in a loop when less room is left than the loop has in use", () => {
    const { keep, work } = program();
    for (let i = 0; i < 2; i++) keep!((3830 / 2 / 4) * MEGABYTE);
    // The loop leaves 1 GB behind, and there are 266 MB for it.
    expect(work!(200)).toBe(8 + 7);
  });
});
