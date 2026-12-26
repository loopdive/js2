// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { specializeCompactRecordAppends } from "../src/backend/wasmgc/program/compact-record-appends.js";
import { LOOKUP_ONLY_ORDINAL } from "../src/backend/wasmgc/program/compact-record-shapes.js";
import type { RecordLayout } from "../src/backend/wasmgc/program/compact-record-storage.js";
import { localGet as get, localSet as set, i32Const as n } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralModule } from "./helpers/neutral-programs.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const d: RecordLayout = {
  record: 1,
  shape: 2,
  tail: 3,
  object: 4,
  propMap: 5,
  propEntry: 6,
  hashedString: 7,
  transition: 2,
  offset: 6,
  emptyShape: 4,
  receiver: 0,
  state: 0,
  initialize: 0,
  createWithPrototype: 0,
  findOwn: 0,
  insert: 0,
  grow: 0,
  initializers: [],
};

function fixture() {
  const mod = neutralModule();
  mod.types.push(
    { kind: "func", params: [anyref, anyref, anyref, anyref], results: [i32] },
    { kind: "func", params: [], results: [anyref] },
  );
  for (const name of ["first", "second"])
    mod.globals.push({
      name,
      type: anyref,
      mutable: false,
      init: [{ op: "record.new", type: d.hashedString }],
    });
  const put = (key: number, receiver: number = 0): NeutralInstr[] => [
    get(0),
    global(key),
    get(1),
    get(receiver),
    call(1),
    { op: "drop" },
  ];
  mod.functions = [1, 0, 1, 1, 1].map((typeIdx, i) => ({
    typeIdx,
    name: "method" + i,
    exported: false,
    locals:
      i === 4
        ? [
            { name: "result", type: anyref },
            { name: "value", type: anyref },
          ]
        : [],
    body: [],
  }));
  mod.functions[4]!.body = [call(0), set(0), ...put(0), ...put(1), ...put(1), get(0)];
  return mod;
}

it("shares an ordinal helper and uses a lookup-only shape cache", () => {
  const mod = fixture();
  const result = specializeCompactRecordAppends(mod, d, 1, 3, new Map(), undefined);
  const added = result.functions.slice(5);
  expect(added).toHaveLength(2);
  expect(result.globals).toHaveLength(mod.globals.length + 1);
  expect(result.types.at(-2)).toMatchObject({ kind: "array", element: { kind: "ref_null", typeIdx: d.shape } });
  const original = result.functions[4]!.body;
  expect(original.filter((op) => op.op === "call")).toEqual([call(0), call(5), call(6), call(6)]);
  for (const [i, fn] of added.entries()) {
    const fast = fn.body[0];
    if (fast?.op !== "block") throw new Error("Missing guarded Append");
    expect(fast.body).toContainEqual(n(3 + i));
    expect(fast.body).toContainEqual(call(3));
    expect(fast.body.filter((op) => op.op === "record.set").map((op) => [op.type, op.field])).toEqual([
      [d.record, d.offset + 1 + 3 + i],
      [d.record, d.offset],
      [d.object, OBJECT_FIELD.count],
      [d.object, OBJECT_FIELD.nextSeq],
    ]);
    let lookups = 0;
    walkInstructionDag(fast.body, (op) => {
      if (op.op === "if" && op.then.some((item) => item.op === "call" && item.funcIdx === d.transition)) {
        const transition = op.then.findIndex((item) => item.op === "call" && item.funcIdx === d.transition);
        expect(op.then[transition - 2]).toEqual(n(LOOKUP_ONLY_ORDINAL));
        lookups++;
      }
    });
    expect(lookups).toBe(1);
    expect(fn.body.slice(-5)).toEqual([get(0), get(1), get(2), get(3), call(1)]);
  }
});

it("keeps dynamic keys, different receivers, and unstable call results with the original setter", () => {
  for (const change of ["receiver", "key", "producer"] as const) {
    const mod = fixture();
    const body = mod.functions[4]!.body;
    if (change === "receiver") body[5] = get(1);
    if (change === "key") body[3] = get(1);
    if (change === "producer") body.unshift(get(1), set(0));
    else {
      // The two other literal sites are independently eligible, even
      // when the first is dynamic. Only those two may change.
      const mixed = specializeCompactRecordAppends(mod, d, 1, 3, new Map(), undefined);
      expect(mixed.functions[4]!.body.slice(0, 8)).toEqual(body.slice(0, 8));
      expect(mixed.functions[4]!.body.filter((op) => op.op === "call")).toEqual([call(0), call(1), call(5), call(5)]);
      const others = [...body];
      for (const i of [8, 14]) others[i + (change === "receiver" ? 3 : 1)] = get(1);
      mod.functions[4]!.body = others;
    }
    expect(specializeCompactRecordAppends(mod, d, 1, 3, new Map(), undefined)).toBe(mod);
  }
});
