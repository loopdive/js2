// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { registerNumberSlots } from "../src/backend/wasmgc/program/number-projection.js";
import { specializeNumberRegions } from "../src/backend/wasmgc/program/number-regions.js";
import { physicalFunctionIndex } from "../src/wasm/physical/validate-module.js";
import type { ValType } from "../src/ir/types.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";
import { neutralModule, onColumns } from "./helpers/neutral-programs.js";

const value: ValType = { kind: "anyref" };
const double: ValType = { kind: "f64" };
const empty = { kind: "empty" } as const;
const arg: NeutralInstr = { op: "local.get", index: 0 };
const flag: NeutralInstr = { op: "local.get", index: 1 };
const drop: NeutralInstr = { op: "drop" };
const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
// Ordinals are the reverse of the physical slots, just as after a reordered reservation.
const check: NeutralInstr = { op: "call", funcIdx: STABLE_FUNC_BASE + 1 };
const unbox: NeutralInstr = { op: "call", funcIdx: STABLE_FUNC_BASE };
const read = (): NeutralInstr[] => [arg, unbox, drop];
const rebind: NeutralInstr[] = [nil, { op: "local.set", index: 0 }];
const guard = (then: NeutralInstr[], other: NeutralInstr[] = []): NeutralInstr[] => [
  arg,
  check,
  { op: "if", blockType: empty, then, else: other },
];

function calls(body: NeutralInstr[], mutable = false) {
  const mod = neutralModule();
  mod.types.push(
    { kind: "struct", name: "Number", fields: [{ name: "value", type: double, mutable }] },
    { kind: "func", params: [value], results: [{ kind: "i32" }] },
    { kind: "func", params: [value], results: [double] },
    { kind: "func", params: [value, { kind: "i32" }], results: [] },
    { kind: "func", params: [], results: [] },
  );
  mod.tags.push({ name: "exception", typeIdx: 4 });
  mod.functions.push(
    { name: "check", typeIdx: 1, locals: [], exported: false, body: [{ op: "unreachable" }] },
    { name: "unbox", typeIdx: 2, locals: [], exported: false, body: [{ op: "unreachable" }] },
    { name: "subject", typeIdx: 3, locals: [{ name: "other", type: value }], exported: false, body },
  );
  mod.funcOrdinalToPosition.push(1, 0);
  registerNumberSlots(mod.types, { isNumber: 0, unboxNumber: 1, primitiveTests: [], boxedNumber: 0 });
  const original = structuredClone(body);
  const out = onColumns((packed) => specializeNumberRegions(mod, packed), mod);
  expect(body).toEqual(original);
  const names: string[] = [];
  walkInstructions(out.functions[2]!.body, (op) => {
    if (op.op === "call") names.push(out.functions[physicalFunctionIndex(out, op.funcIdx)]!.name);
  });
  return names;
}

it("shares only demanded payloads from the current local definition under a dominating Number test", () => {
  const invariant: NeutralInstr = { op: "loop", blockType: empty, body: read() };
  // A recursive call cannot mutate a local in this activation. A sibling and a join lack the proof.
  expect(calls([...guard([...read(), nil, flag, { op: "call", funcIdx: 2 }, invariant], read()), ...read()])).toEqual([
    "__project_number",
    "subject",
    "unbox",
    "unbox",
  ]);
  expect(calls([arg, check, drop, arg, check, drop])).toEqual(["check"]);
  expect(calls(guard(read()), true)).toEqual(["check", "unbox"]);

  const shared = read();
  expect(calls(guard(shared, shared))).toEqual(["check", "unbox", "unbox"]);
  const barriers: Record<string, NeutralInstr[]> = {
    set: [...rebind, ...read()],
    tee: [nil, { op: "local.tee", index: 0 }, drop, ...read()],
    join: [flag, { op: "if", blockType: empty, then: rebind }, ...read()],
    backedge: [
      {
        op: "loop",
        blockType: empty,
        body: [
          ...read(),
          ...rebind,
          flag,
          { op: "i32.const", value: 0 },
          { op: "local.set", index: 1 },
          { op: "br_if", depth: 0 },
        ],
      },
    ],
    handler: [
      {
        op: "block",
        blockType: empty,
        body: [
          {
            op: "try_table",
            blockType: empty,
            catches: [{ kind: "catch_all", depth: 0 }],
            body: [...rebind, { op: "throw", tagIdx: 0 }],
          },
        ],
      },
      ...read(),
    ],
  };
  for (const [label, ops] of Object.entries(barriers)) {
    expect(calls(guard(ops)), label).toEqual(["check", "unbox"]);
  }
  expect(calls([...guard(read()), ...rebind, ...guard(read())])).toEqual(["__project_number", "__project_number"]);
});

it("carries a saved Number witness only to its own true edge and definition", () => {
  const store: NeutralInstr = { op: "local.set", index: 1 };
  const branch: NeutralInstr = { op: "if", blockType: empty, then: read(), else: read() };
  const saved = [arg, check, store];
  expect(calls([...saved, flag, branch, ...read()])).toEqual(["__project_number", "unbox", "unbox"]);
  expect(calls([arg, check, { op: "local.tee", index: 1 }, branch])).toEqual(["__project_number", "unbox"]);
  // A fresh test after reassigning the input is independent of the old flag.
  expect(calls([...saved, ...rebind, arg, check, drop, flag, branch])).toEqual(["check", "check", "unbox", "unbox"]);
  const overwrite: NeutralInstr[] = [{ op: "i32.const", value: 1 }, store];
  // Both blocks refer to the same packed list, only one has the original flag.
  const shared: NeutralInstr[] = [flag, branch];
  const block: NeutralInstr = { op: "block", blockType: empty, body: shared };
  expect(calls([...saved, block, ...overwrite, block])).toEqual(["check", "unbox", "unbox", "unbox", "unbox"]);
  const blocks: NeutralInstr[][] = [
    [...overwrite, flag, branch],
    [flag, { op: "if", blockType: empty, then: overwrite }, flag, branch],
    [{ op: "loop", blockType: empty, body: [flag, branch, ...overwrite, flag, { op: "br_if", depth: 0 }] }],
    [{ op: "loop", blockType: empty, body: [flag, branch, ...rebind, flag, { op: "br_if", depth: 0 }] }],
  ];
  for (const body of blocks) expect(calls([...saved, ...body])).toEqual(["check", "unbox", "unbox"]);
});

it("uses a saved conjunction as proof for both inputs and rejects disjunctions", () => {
  const other: NeutralInstr = { op: "local.get", index: 2 };
  const subject = (op: "i32.and" | "i32.or", before: NeutralInstr[] = []) =>
    calls([
      arg,
      check,
      other,
      check,
      { op },
      { op: "local.set", index: 1 },
      ...before,
      flag,
      { op: "if", blockType: empty, then: [...read(), other, unbox, drop] },
    ]);
  expect(subject("i32.and")).toEqual(["__project_number", "__project_number"]);
  expect(subject("i32.and", rebind)).toEqual(["check", "__project_number", "unbox"]);
  expect(subject("i32.or")).toEqual(["check", "check", "unbox", "unbox"]);
});
