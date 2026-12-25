// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9488 — a record with more fields than a function can have parameters, such as the variables of a large function.

import { expect, it } from "vitest";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { BACKENDS, constant, I32, INPUT, reserveBodies, reserveRecord, run } from "./helpers/neutral-programs.js";

it.each(BACKENDS)("makes records of many fields on %s", (backend) => {
  const counts = [999, 1001, 2500];
  const programs = run(backend, (tx) => {
    const bodies = counts.flatMap((count) => {
      const isWide = (field: number) => field % 3 === 0;
      const types = Array.from({ length: count }, (_, field) => (isWide(field) ? ({ kind: "f64" } as const) : I32));
      const type = reserveRecord(tx, `r${count}`, types);
      const values = types.flatMap((_, field): NeutralInstr[] => [
        INPUT,
        constant(field),
        { op: "i32.add" },
        ...(isWide(field) ? [{ op: "f64.convert_i32_s" } as const] : []),
      ]);
      return [0, 1, 500, 501, 502, 998, 999, 1500, 1501, 1502, count - 1]
        .filter((field) => field < count)
        .map((field): [string, NeutralInstr[]] => [
          `${count}:${field}`,
          [
            ...values,
            { op: "record.new", type },
            { op: "record.get", type, field },
            ...(isWide(field) ? [{ op: "i32.trunc_sat_f64_s" } as const] : []),
          ],
        ]);
    });
    const fill = reserveBodies(tx, Object.fromEntries(bodies));
    tx.freezeReservations();
    fill();
  });
  const read = Object.entries(programs).filter(([name]) => name.includes(":"));
  expect(read.length).toBeGreaterThan(20);
  for (const [name, value] of read) expect([name, value(7)]).toEqual([name, Number(name.split(":")[1]) + 7]);
});
