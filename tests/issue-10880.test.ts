// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import {
  BACKENDS,
  constant,
  I32,
  INPUT,
  lower,
  nullable,
  outcome,
  reserveBodies,
  run,
} from "./helpers/neutral-programs.js";

// A mask does not establish that the sequence is nonempty or needs a power-of-two length.
function masked(tx: PhysicalModuleReservations) {
  const { typeIndex: type } = tx.reserveType("bucket", { kind: "array", name: "bucket", element: I32, mutable: true });
  const sequence = (length: number): NeutralInstr[] => [
    ...[7, 8, 9].slice(0, length).map((n) => constant(n)),
    { op: "sequence.new_fixed", type, length },
    { op: "local.tee", index: 1 },
    INPUT,
    constant(length - 1),
    { op: "i32.and" },
  ];
  const read = { op: "sequence.get", type, maskedIndex: true } as const;
  const store = { op: "sequence.set", type, maskedIndex: true } as const;
  const fill = reserveBodies(
    tx,
    {
      emptyRead: [...sequence(0), read],
      emptyWrite: [...sequence(0), constant(11), store, constant(0)],
      read: [...sequence(3), read],
      write: [
        ...sequence(3),
        constant(11),
        store,
        { op: "local.get", index: 1 },
        constant(2),
        { op: "sequence.get", type },
      ],
    },
    [nullable(type)],
  );
  tx.freezeReservations();
  fill();
}

it.each(BACKENDS)("traps on an empty table and masks signed inputs (%s)", (backend) => {
  const { emptyRead, emptyWrite, read, write } = run(backend, masked);
  for (const index of [0, 1, 2, -1, -2147483648]) {
    expect(outcome(() => emptyRead!(index))).toBe("trap");
    expect(outcome(() => emptyWrite!(index))).toBe("trap");
    expect(read!(index)).toBe(index & 2 ? 9 : 7);
    expect(write!(index)).toBe(index & 2 ? 11 : 9);
  }
});

it("keeps the normal comparison on an unproven index only", () => {
  const tests = Object.fromEntries(
    lower("linear", masked).functions.map(({ name, body }) => [
      name,
      JSON.stringify(body).split('"i32.le_u"').length - 1,
    ]),
  );
  expect(tests).toMatchObject({ emptyRead: 0, emptyWrite: 0, read: 0, write: 1 });
});
