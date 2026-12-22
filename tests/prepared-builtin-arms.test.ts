// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { outlineBuiltinArms } from "../src/backend/wasmgc/program/cold-branches.js";
import { type ValType } from "../src/ir/types.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { buildStandardTryTable } from "../src/wasm/physical/exception-control.js";
import { neutralModule } from "./helpers/neutral-programs.js";

const ref: ValType = { kind: "anyref" };
const blockType = { kind: "val" as const, type: ref };
const read = (index: number): PlainInstr => ({ op: "local.get", index });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const drop: NeutralInstr = { op: "drop" };
const pad = Array<NeutralInstr>(80).fill({ op: "nop" });
function site(receiver: number, spill: number, extra: NeutralInstr[] = pad, global = 0): NeutralInstr[] {
  return [
    read(receiver),
    read(receiver),
    call(0),
    {
      op: "if",
      blockType,
      then: [
        read(receiver),
        { op: "local.set", index: spill },
        ...extra,
        { op: "global.get", index: global },
        drop,
        read(spill),
      ],
      else: [read(receiver)],
    },
  ];
}
function fixture(...bodies: NeutralInstr[][]) {
  const mod = neutralModule();
  mod.types.push(
    { kind: "func", params: [ref, ref], results: [{ kind: "i32" }] },
    { kind: "func", params: [ref, ref], results: [ref] },
  );
  mod.functions.push(
    { name: "identity", typeIdx: 0, exported: false, locals: [], body: [{ op: "i32.const", value: 1 }] },
    ...bodies.map((body, i) => ({
      name: "method" + i,
      typeIdx: 1,
      exported: false,
      body,
      locals: [
        { name: "a", type: ref },
        { name: "b", type: ref },
      ],
    })),
  );
  return mod;
}

it("shares large builtin arms modulo receiver and private scratch numbering only", () => {
  const mod = fixture(site(0, 2), site(1, 3), site(0, 2, pad, 1), [...site(0, 2), drop, read(2)]);
  const shared = outlineBuiltinArms(mod, 0);
  expect(shared.functions).toHaveLength(mod.functions.length + 1);
  expect(shared.types.at(-1)).toEqual({ kind: "func", params: [ref], results: [ref] });
  for (const i of [0, 1]) {
    const before = mod.functions[i + 1]!.body;
    expect(shared.functions[i + 1]!.body).toEqual([
      ...before.slice(0, 3),
      { ...before[3], then: [read(i), call(mod.functions.length)] },
    ]);
  }
  expect(shared.functions.slice(3, -1)).toEqual(mod.functions.slice(3));
  expect(outlineBuiltinArms(mod, undefined)).toBe(mod);
});

it("leaves small, mapped, escaping and exceptional builtin arms alone", () => {
  const exceptions: NeutralInstr[] = [
    ...site(0, 2),
    drop,
    buildStandardTryTable(blockType, [read(0)], [{ kind: "catch_all", body: [read(2)] }]),
  ];
  const mapped: NeutralInstr = { op: "nop", sourcePos: { file: "fixture.js", line: 2, column: 1 } };
  for (const body of [
    exceptions,
    site(0, 2, []),
    site(0, 2, [mapped, ...pad]),
    site(0, 2, [read(2), { op: "return" }, ...pad]),
    site(0, 2, [read(2), { op: "br_on_non_null", depth: 0 }, ...pad]),
    site(0, 2, [read(0), read(1), { op: "return_call", funcIdx: 1 }, ...pad]),
  ]) {
    const mod = fixture(body, structuredClone(body));
    expect(outlineBuiltinArms(mod, 0)).toBe(mod);
  }
});
