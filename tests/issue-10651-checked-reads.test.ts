// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import {
  BACKENDS,
  INPUT,
  constant,
  instantiate,
  lower,
  nullable,
  outcome,
  reserveBodies,
} from "./helpers/neutral-programs.js";

for (const kind of ["i8", "i32"] as const) {
  it.each(BACKENDS)("uses only the immediately checked " + kind + " row and sequence on %s", (backend) => {
    const mod = lower(backend, (tx) => {
      const type = tx.reserveType("keys", {
        kind: "array",
        name: "keys",
        element: { kind },
        mutable: true,
      }).typeIndex;
      const get = (index: number): NeutralInstr => ({ op: "local.get", index });
      function read(guard: NeutralInstr[], sequence = 1, index = 0, gap: NeutralInstr[] = []): NeutralInstr[] {
        return [
          constant(11),
          constant(33),
          { op: "sequence.new_fixed", type, length: 2 },
          { op: "local.set", index: 1 },
          constant(42),
          { op: "sequence.new_fixed", type, length: 1 },
          { op: "local.set", index: 2 },
          {
            op: "block",
            blockType: { kind: "empty" },
            body: [
              ...guard,
              { op: "br_if", depth: 0 },
              ...gap,
              get(sequence),
              get(index),
              { op: kind === "i8" ? "sequence.get_unsigned" : "sequence.get", type },
              { op: "return" },
            ],
          },
          constant(-1),
        ];
      }
      const length: NeutralInstr[] = [get(1), { op: "sequence.length" }];
      const guard: NeutralInstr[] = [INPUT, ...length, { op: "i32.ge_u" }];
      const fill = reserveBodies(
        tx,
        {
          checked: read(guard),
          reversed: read([...length, INPUT, { op: "i32.le_u" }]),
          remembered: read([INPUT, { op: "local.tee", index: 3 }, ...length, { op: "i32.ge_u" }], 1, 3),
          // A tee copies length here. It cannot provide a second, independent operand.
          copiedLength: read([INPUT, ...length, { op: "local.tee", index: 3 }, { op: "i32.le_u" }], 1, 3),
          other: read(guard, 2),
          changed: read(guard, 1, 0, [constant(2), { op: "local.set", index: 0 }]),
          different: read([constant(0), { op: "local.tee", index: 3 }, ...length, { op: "i32.ge_u" }]),
          signed: read([INPUT, ...length, { op: "i32.ge_s" }]),
          exclusive: read([INPUT, ...length, { op: "i32.gt_u" }]),
        },
        [nullable(type), nullable(type), { kind: "i32" }],
      );
      tx.freezeReservations();
      fill();
    });
    const api = instantiate(emitBinary(mod));
    for (const name of ["checked", "reversed", "remembered"]) {
      expect([0, 1, 2, -1, 0x7fffffff].map((i) => api[name]!(i))).toEqual([11, 33, -1, -1, -1]);
    }
    expect(api.other!(0)).toBe(42);
    for (const [name, index] of [
      ["other", 1],
      ["copiedLength", 3],
      ["changed", 0],
      ["different", 2],
      ["signed", -1],
      ["exclusive", 2],
    ] as const)
      expect(outcome(() => api[name]!(index))).toBe("trap");
    if (backend === "linear") {
      for (const name of [
        "other",
        "changed",
        "different",
        "signed",
        "exclusive",
        "checked",
        "reversed",
        "remembered",
      ]) {
        let checks = 0;
        walkInstructions(mod.functions.find((fn) => fn.name === name)!.body, (op) => {
          if (op.op === "i32.le_u") checks++;
        });
        expect(checks, name).toBe(["checked", "remembered"].includes(name) ? 0 : 1);
      }
    }
  });
}
