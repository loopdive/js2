// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { carryLocalReferenceFacts } from "../src/backend/wasmgc/program/local-reference-facts.js";
import { emitBinary } from "../src/emit/binary.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { buildStandardTryTable } from "../src/wasm/physical/exception-control.js";
import * as wasm from "./helpers/neutral-programs.js";

const { constant, EMPTY, I32, INPUT } = wasm;
const ref = { kind: "eqref" } as const;
const get = (index: number): NeutralInstr => ({ op: "local.get", index });
const set = (index: number): NeutralInstr => ({ op: "local.set", index });
const call = (funcIdx: number): NeutralInstr => ({ op: "call", funcIdx });
const box = (bit: number): NeutralInstr[] => [constant(bit), call(1)];
const nil: NeutralInstr = { op: "object.null", type: 0 };

function example(mode: string) {
  const mod = wasm.neutralModule();
  mod.types.push(
    { kind: "struct", role: "boolean", name: "B", fields: [{ name: "bit", type: I32, mutable: false }] },
    { kind: "func", params: [ref], results: [I32] },
    { kind: "func", params: [I32], results: [ref] },
    { kind: "func", params: [I32], results: [I32] },
    { kind: "func", params: [], results: [] },
  );
  mod.invocationContext = {
    globals: [0, 1, 2],
    constructRecord: [],
    adapters: [],
    booleanDemand: { box: 1, check: 0 },
  };
  function add(name: string, typeIdx: number, body: NeutralInstr[]) {
    mod.functions.push({ name, typeIdx, body, locals: [], exported: false });
  }
  add("check", 1, [
    INPUT,
    { op: "object.is", type: 0 },
    {
      op: "if",
      blockType: { kind: "val", type: I32 },
      then: [INPUT, { op: "object.as", type: 0 }, { op: "record.get", type: 0, field: 0 }],
      else: [constant(0)],
    },
  ]);
  add("box", 2, [INPUT, { op: "record.new", type: 0 }]);
  add("maybe", 2, [INPUT, { op: "if", blockType: { kind: "val", type: ref }, then: box(1), else: [nil] }]);
  const entry = mode === "entry" ? [INPUT, call(2)] : box(1);
  const last: NeutralInstr[] = mode === "zero" ? [constant(0), { op: "integer.box" }] : box(0);
  const more: NeutralInstr[] = mode === "null" ? [nil, set(1)] : [...box(1), set(1)];
  if (mode === "nullable") more.push(constant(0), call(2), set(1));
  if (mode === "catch") {
    mod.tags.push({ typeIdx: 4, name: "failure" });
    more.push(buildStandardTryTable(EMPTY, [{ op: "throw", tagIdx: 0 }], [{ kind: "catch_all", body: [nil, set(1)] }]));
  }
  const body: NeutralInstr[] = [
    // Save the current truth bit and whether the flag still aliases its initial value.
    get(1),
    call(0),
    get(1),
    get(2),
    { op: "object.same" },
    constant(2),
    { op: "i32.mul" },
    { op: "i32.add" },
    set(3),
    INPUT,
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
    INPUT,
    constant(1),
    { op: "i32.sub" },
    { op: "local.tee", index: 0 },
    { op: "if", blockType: EMPTY, then: more, else: [...last, { op: "local.tee", index: 1 }, { op: "drop" }] },
    { op: "br", depth: 0 },
  ];
  mod.functions.push({
    name: "run",
    typeIdx: 3,
    exported: true,
    locals: [ref, ref, I32].map((type, i) => ({ name: "v" + i, type })),
    body: [
      ...entry,
      set(1),
      get(1),
      set(2),
      { op: "block", blockType: EMPTY, body: [{ op: "loop", blockType: EMPTY, body }] },
      get(3),
    ],
  });
  mod.exports.push({ name: "run", desc: { kind: "func", index: 3 } });
  return mod;
}

it.each(["boolean", "entry", "zero", "null", "nullable", "catch"])(
  "preserves only the proven loop type (%s)",
  (mode) => {
    const before = example(mode);
    const after = wasm.onColumns(carryLocalReferenceFacts, before);
    for (const mod of [before, after]) {
      for (const binary of [wasm.emitGc(mod), emitBinary(wasm.inLinearMemory(mod))]) {
        const run = wasm.instantiate(Uint8Array.from(binary)).run!;
        expect([run(0), run(1), run(2)]).toEqual([mode === "entry" ? 2 : 3, 0, 0]);
      }
    }
    const reads: string[] = [];
    walkInstructionDag(after.functions[3]!.body, (i) => {
      if (i.op === "record.get" || (i.op === "call" && i.funcIdx === 0)) reads.push(i.op);
    });
    expect(reads).toEqual([mode === "boolean" ? "record.get" : "call"]);
  },
);
