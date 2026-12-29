// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { withCopyingConcat } from "../src/compiler/linear-concat.js";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";
import { get } from "../src/backend/linear/emit.js";
import {
  BACKENDS,
  constant,
  neutralModule,
  I32,
  nullable,
  outcome,
  run,
  type Backend,
} from "./helpers/neutral-programs.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { laneOptions } from "./helpers/backend-parity.js";

const units = Array.from({ length: 18 }, (_, i) => (i * 4127 + 0xd800) & 0xffff);

function moves(backend: Backend) {
  return run(backend, (tx) => {
    const type = tx.reserveType("units", {
      kind: "array",
      name: "units",
      element: { kind: "i16" },
      mutable: true,
    }).typeIndex;
    const fn = tx.reserveFunction("read", "read", { params: [I32, I32, I32, I32], results: [I32] });
    tx.freezeReservations();
    tx.defineExport("readResult", "read", fn);
    tx.fillFunction(fn, {
      locals: [{ name: "data", type: nullable(type) }],
      body: [
        ...units.map(constant),
        { op: "sequence.new_fixed", type, length: units.length },
        { op: "local.tee", index: 4 },
        get(0),
        get(4),
        get(1),
        get(2),
        { op: "sequence.copy", to: type, from: type },
        get(4),
        get(3),
        { op: "sequence.get_unsigned", type },
      ],
    });
  }).read!;
}

describe.each(BACKENDS)("short string pieces on %s", (backend) => {
  it("loads both ends before writing either one", () => {
    const read = moves(backend);
    for (let count = 0; count <= 10; count++)
      for (const dest of [0, 1, 3, units.length - count])
        for (const src of [0, 1, 4, units.length - count]) {
          const expected = units.slice().copyWithin(dest, src, src + count);
          expect(units.map((_, i) => read(dest, src, count, i))).toEqual(expected);
        }
  });
  it("checks source and destination even for an empty range", () => {
    const read = moves(backend);
    for (const [offset, n] of [
      [19, 0],
      [16, 3],
      [11, 8],
      [-1, 1],
      [2, 0xffffffff],
    ] as const) {
      expect(outcome(() => read(offset, 0, n, 0))).toBe("trap");
      expect(outcome(() => read(0, offset, n, 0))).toBe("trap");
    }
  });
  it("joins slices, encoded text and ropes with unpaired UTF-16 units", async () => {
    await agreesWithNode(
      `
     function join(a,b,c){ return a+"|"+b+"-"+c; }
     var out="", src=":abcdefghijklmnopqrstuvwxyz0123456789/+";
     for(var i=0;i<18;i++) {
       var x=src.slice(1,1+i),y=src.slice(3,5+i);
       out+=join(x,y,i%2?"🌐":"東京")+";";
     }
     var long=src+src+src;
     out+=join("",long,"end")+join("a","",long.slice(1,13));
     out+=join("\\uD800","\\u0000","\\uDC00");
     out+=join("a","b");
   `,
      true,
      { ...runnerOptions(), ...laneOptions(backend) },
      freshRealmOut,
    );
  }, 60000);
});

it("uses the position of each batch after imports and function reordering", () => {
  const mod = neutralModule();
  const text = nullable(0);
  mod.types.push({ kind: "struct", name: "text", fields: [], superTypeIdx: -1 });
  mod.imports.push({ module: "env", name: "append", desc: { kind: "func", typeIdx: 1 } });
  for (const size of [2, 3, 4]) {
    mod.types.push({ kind: "func", params: Array.from({ length: size }, () => text), results: [text] });
    mod.functions.push({ name: "join" + size, typeIdx: size - 1, exported: false, locals: [], body: [get(0)] });
  }
  mod.funcOrdinalToPosition.push(2, 0, 1);
  mod.copyingConcat = {
    concat: STABLE_FUNC_BASE + 1,
    anyStrTypeIdx: 0,
    consStrTypeIdx: 0,
    strTypeIdx: 0,
    locals: [],
    body: [get(1)],
    batches: [
      { handle: STABLE_FUNC_BASE, locals: [], body: [get(3)] },
      { handle: STABLE_FUNC_BASE + 2, locals: [], body: [get(2)] },
    ],
  };
  expect(withCopyingConcat(mod).functions.map((f) => f.body)).toEqual([[get(1)], [get(2)], [get(3)]]);
  expect(mod.functions.map((f) => f.body)).toEqual([[get(0)], [get(0)], [get(0)]]);
});
