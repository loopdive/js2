// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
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
  reserveRecord,
} from "./helpers/neutral-programs.js";

// The array marks all the wrappers before the stack can drain. Only the wrappers
// reach the earlier boxes. A wrapper that misses the stack must be scanned again.
it("finds the ends of live blocks on a second pass with a full marking stack", () => {
  const mod = lower("linear", (tx) => {
    const box = reserveRecord(tx, "box", [I32]);
    const wrapper = reserveRecord(tx, "wrapper", [nullable(box)]);
    const type = tx.reserveType("list", {
      kind: "array",
      name: "list",
      element: nullable(wrapper),
      mutable: true,
    }).typeIndex;
    const root = tx.reserveGlobal("root", "root", nullable(type), true);
    const list: NeutralInstr = { op: "global.get", index: 0 };
    const i: NeutralInstr = { op: "local.get", index: 1 };
    const fill = reserveBodies(
      tx,
      {
        save: [
          constant(3 * 2 ** 18),
          { op: "sequence.new_default", type },
          { op: "global.set", index: 0 },
          INPUT,
          { op: "sequence.new_default", type },
          { op: "global.set", index: 0 },
          {
            op: "loop",
            blockType: EMPTY,
            body: [
              list,
              i,
              i,
              { op: "record.new", type: box },
              { op: "record.new", type: wrapper },
              { op: "sequence.set", type },
              i,
              constant(1),
              { op: "i32.add" },
              { op: "local.tee", index: 1 },
              INPUT,
              { op: "i32.lt_u" },
              { op: "br_if", depth: 0 },
            ],
          },
          INPUT,
        ],
        allocate: [INPUT, { op: "sequence.new_default", type }, { op: "drop" }, INPUT],
        read: [
          list,
          INPUT,
          { op: "sequence.get", type },
          { op: "record.get", type: wrapper, field: 0 },
          { op: "record.get", type: box, field: 0 },
        ],
      },
      [I32],
    );
    tx.freezeReservations();
    tx.fillGlobal(root, [{ op: "object.null", type }]);
    fill();
  });
  // Five MiB leave space for two 16,384-entry stack segments after the blocks and the bitmap.
  mod.memories[0] = { min: 80, max: 80 };
  const index = mod.globals.findIndex(({ name }) => name === "__compact_stack");
  mod.exports.push({ name: "stack", desc: { kind: "global", index } });
  const api = instantiate(emitBinary(mod)) as Exports & { stack: WebAssembly.Global };
  api.save!(50_000);
  // This allocation needs more than the remaining space, so the call must reclaim the first array.
  api.allocate!(100_000);
  expect(api.stack.value).toBeGreaterThan(5 * 2 ** 20 - 50_000 * 4);
  for (const id of [0, 16_383, 16_384, 32_767, 32_768, 49_999]) expect(api.read!(id)).toBe(id);
});
