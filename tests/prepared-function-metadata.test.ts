// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { sharedFunctionMetadata } from "../src/backend/wasmgc/program/function-metadata.js";
import { postponeFunctionObjects } from "../src/backend/wasmgc/program/pending-function-objects.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { packModule, unpackModule } from "../src/wasm/physical/packed-code.js";
import { type NeutralModule, neutralModule } from "./helpers/neutral-programs.js";
import { globalGet, i32Const, localGet } from "../src/runtime/wasmgc/values/emit-idioms.js";

it("shares only arguments that are all constant", () => {
  const name = { name: "name", mutable: false, type: { kind: "i32" as const }, init: [i32Const(8)] };
  const shared = sharedFunctionMetadata([name, { ...name, name: "other", mutable: true }], 3);
  for (const args of [
    [globalGet(1), i32Const(2)],
    [globalGet(0), localGet(1)],
  ])
    expect(shared.share(args, 4)).toBeUndefined();
  expect(shared.globals).toHaveLength(2);
  const args = [globalGet(0), i32Const(2)];
  expect(shared.share(args, 4)).toEqual([
    { op: "object.as", type: 3 },
    globalGet(2),
    { op: "record.set", type: 3, field: 2 },
  ]);
  expect(shared.globals[2]).toMatchObject({ mutable: false, init: [...args, { op: "record.new", type: 4 }] });
});

it("keeps a call whose arguments stand in front of the block that holds it", () => {
  const i32: ValType = { kind: "i32" };
  const [bag, closure]: ValType[] = [
    { kind: "ref_null", typeIdx: 0 },
    { kind: "ref_null", typeIdx: 1 },
  ];
  const field = (name: string, type: ValType) => ({ name, type, mutable: true });
  const module = neutralModule();
  module.types.push(
    { kind: "struct", name: "bag", superTypeIdx: -1, fields: [field("held", i32)] },
    {
      kind: "struct",
      name: "closure",
      superTypeIdx: -1,
      fields: [field("a", i32), field("b", i32), field("bag", bag!)],
    },
    { kind: "func", params: [closure!, i32], results: [] },
    { kind: "func", params: [closure!], results: [] },
  );
  const add = (name: string, typeIdx: number, body: NeutralInstr[]) =>
    module.functions.push({
      name,
      typeIdx,
      locals: typeIdx === 2 ? [{ name: "o", type: bag! }] : [],
      body,
      exported: false,
    });
  add("initialize", 2, [
    localGet(0),
    localGet(1),
    { op: "record.new", type: 0 },
    { op: "local.tee", index: 2 },
    { op: "record.set", type: 1, field: 2 },
  ]);
  const call: NeutralInstr = { op: "call", funcIdx: 0 };
  add("together", 3, [localGet(0), i32Const(3), call]);
  const apart: NeutralInstr[] = [
    localGet(0),
    i32Const(3),
    { op: "block", blockType: { kind: "type", typeIdx: 2 }, body: [call] },
  ];
  add("apart", 3, apart);
  const slots = { closureRoot: 1, initializers: [0], builtinTypes: new Set<number>() };
  const after = unpackModule<NeutralModule>(postponeFunctionObjects(packModule(module, false, "neutral"), slots));
  expect(after.functions[1]!.body.map(({ op }) => op)).toEqual(["local.get", "object.as", "global.get", "record.set"]);
  expect(after.functions[2]!.body).toEqual(apart);
});
