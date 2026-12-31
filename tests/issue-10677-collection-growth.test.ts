// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import {
  constant,
  EMPTY,
  type Exports,
  I32,
  INPUT,
  instantiate,
  lower,
  nullable,
  reserveBodies,
} from "./helpers/neutral-programs.js";

const MIB = 1 << 20;

// The first pass leaves one MiB alive after the initial burst of garbage.
// The second replaces the surviving array. The third only observes the result.
function phases(mb: number, burst = 16) {
  const mod = lower("linear", (tx) => {
    const words = tx.reserveType("words", { kind: "array", name: "words", element: I32, mutable: true }).typeIndex;
    const saved = tx.reserveGlobal("saved", "saved", nullable(words), true);
    const replace = (n: NeutralInstr): NeutralInstr[] => [
      n,
      { op: "sequence.new_default", type: words },
      { op: "global.set", index: 0 },
    ];
    const pass: NeutralInstr = { op: "local.get", index: 1 };
    const fill = reserveBodies(
      tx,
      {
        phase: [
          {
            op: "loop",
            ofProgram: true,
            blockType: EMPTY,
            body: [
              pass,
              { op: "i32.eqz" },
              {
                op: "if",
                blockType: EMPTY,
                then: [...replace(constant((burst * MIB) / 4)), ...replace(constant(MIB / 4))],
                else: [pass, constant(1), { op: "i32.eq" }, { op: "if", blockType: EMPTY, then: replace(INPUT) }],
              },
              pass,
              constant(1),
              { op: "i32.add" },
              { op: "local.tee", index: 1 },
              constant(3),
              { op: "i32.lt_s" },
              { op: "br_if", depth: 0 },
            ],
          },
          { op: "global.get", index: 0 },
          { op: "sequence.length" },
        ],
      },
      [I32],
    );
    const shorter = tx.reserveFunction("shorter", "shorter", { params: [I32], results: [I32] });
    tx.freezeReservations();
    tx.defineExport("export:shorter", "shorter", shorter);
    tx.fillFunction(shorter, {
      ofProgram: true,
      locals: [],
      body: [
        { op: "loop", ofProgram: true, blockType: EMPTY, body: [...replace(INPUT), ...replace(constant(MIB / 4))] },
        { op: "global.get", index: 0 },
        { op: "sequence.length" },
      ],
    });
    tx.fillGlobal(saved, [{ op: "object.null", type: words }]);
    fill();
  });
  const index = mod.globals.findIndex(({ name }) => name === "__heap_top");
  expect(index).toBeGreaterThanOrEqual(0);
  mod.exports.push({ name: "top", desc: { kind: "global", index } });
  mod.memories[0] = { min: mb * 16, max: mb * 16 };
  return instantiate(emitBinary(mod)) as Exports & { top: WebAssembly.Global };
}

it.each([
  [40, 3, 4],
  [40, 9, 9],
  [20, 3, 3],
])("with %i MiB available and a %i MiB replacement, keeps %i MiB", (mb, size, kept) => {
  const { phase, top } = phases(mb);
  const start = top.value;
  const length = (size * MIB) / 4;
  expect(phase!(length)).toBe(length);
  expect(Math.floor((top.value - start) / MIB)).toBe(kept);
});

it("defers a smaller function collection only while it fits in the recovered space", () => {
  const { phase, shorter, top } = phases(210, 96);
  const start = top.value;
  const live = () => Math.floor((top.value - start) / MIB);
  expect(phase!(MIB / 4)).toBe(MIB / 4);
  expect(live()).toBe(2);
  expect(shorter!(9 * MIB)).toBe(MIB / 4);
  expect(live()).toBe(39);
  expect(shorter!(9 * MIB)).toBe(MIB / 4);
  expect(live()).toBeLessThan(4);
});

it("#10680 releases a medium temporary before the next call inherits it", () => {
  const { shorter, top } = phases(72);
  const start = top.value;
  for (let i = 0; i < 3; i++) {
    // Replace a 20 MiB allocation with one MiB before returning.
    expect(shorter!(5 * MIB)).toBe(MIB / 4);
    expect(top.value - start).toBeLessThan((i + 2) * MIB);
  }
});
