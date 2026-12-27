// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { fuseBoundTypeTests } from "../src/backend/wasmgc/program/bound-type-tests.js";
import type { ValType } from "../src/ir/types.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import { i32Const as n, localGet as get, localSet as set } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { COMPARABLE_OBJECT, type NeutralInstr, SMALL_INTEGER } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule, onColumns } from "./helpers/neutral-programs.js";

const i32: ValType = { kind: "i32" },
  eq: ValType = { kind: "eqref" };
const result = { kind: "val", type: eq } as const;
const selected = (value: number): NeutralInstr[] => [n(value), { op: "record.new", type: 0 }];
const other = (value: number): NeutralInstr[] => [n(value), { op: "integer.box" }];
function fixture() {
  const mod = neutralModule();
  mod.types.push(
    { kind: "struct", name: "method", fields: [{ name: "capture", type: i32, mutable: false }] },
    {
      kind: "struct",
      name: "entry",
      fields: [
        { name: "key", type: i32, mutable: false },
        { name: "value", type: eq, mutable: true },
      ],
    },
    { kind: "struct", name: "view", fields: [{ name: "slot", type: { kind: "ref", typeIdx: 1 }, mutable: true }] },
    { kind: "func", params: [i32, i32, i32, i32], results: [eq] },
    { kind: "func", params: [i32, i32], results: [i32] },
  );
  mod.globals.push({ name: "calls", type: i32, mutable: true, init: [n(0)] });
  mod.exports.push(
    { name: "calls", desc: { kind: "global", index: 0 } },
    { name: "probe", desc: { kind: "func", index: 1 } },
  );
  mod.functions.push({
    name: "resolve",
    typeIdx: 3,
    exported: false,
    locals: [],
    body: [
      { op: "global.get", index: 0 },
      n(1),
      { op: "i32.add" },
      { op: "global.set", index: 0 },
      get(0),
      { op: "if", blockType: result, then: selected(21), else: other(22) },
    ],
  });
  const read: NeutralInstr = {
    op: "block",
    blockType: result,
    body: [
      get(2),
      { op: "record.get", type: 2, field: 0 },
      { op: "record.get", type: 1, field: 1 },
      { op: "local.tee", index: 3 },
      { op: "br_on_non_null", depth: 0 },
      get(1),
      { op: "global.get", index: 0 },
      n(0),
      n(0),
      { op: "call", funcIdx: 0 },
    ],
  };
  const guarded: NeutralInstr = {
    op: "block",
    blockType: { kind: "val", type: i32 },
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          get(4),
          { op: "object.is", type: 0 },
          { op: "i32.eqz" },
          { op: "br_if", depth: 0 },
          get(4),
          { op: "object.as", type: 0 },
          { op: "record.get", type: 0, field: 0 },
          { op: "br", depth: 1 },
        ],
      },
      get(4),
      { op: "object.as", type: SMALL_INTEGER },
      { op: "integer.unbox" },
    ],
  };
  mod.functions.push({
    name: "probe",
    typeIdx: 4,
    exported: true,
    locals: [
      { name: "view", type: { kind: "ref_null", typeIdx: 2 } },
      { name: "cached", type: eq },
      { name: "method", type: eq },
      { name: "arg", type: i32 },
    ],
    body: [
      n(0),
      get(0),
      {
        op: "if",
        blockType: result,
        then: [get(1), { op: "if", blockType: result, then: selected(11), else: other(12) }],
        else: [{ op: "object.null", type: COMPARABLE_OBJECT }],
      },
      { op: "record.new", type: 1 },
      { op: "record.new", type: 2 },
      set(2),
      read,
      get(0),
      set(5),
      set(4),
      guarded,
      get(5),
      { op: "i32.add" },
      get(3),
      { op: "object.is_null" },
      n(100),
      { op: "i32.mul" },
      { op: "i32.add" },
    ],
  });
  return mod;
}

function check(mod: ReturnType<typeof fixture>) {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  const run = exports.probe as (cached: number, match: number) => number;
  expect([run(1, 1), run(1, 0)]).toEqual([12, 13]);
  expect((exports.calls as WebAssembly.Global).value).toBe(0);
  expect([run(0, 1), run(0, 0)]).toEqual([121, 122]);
  expect((exports.calls as WebAssembly.Global).value).toBe(2);
}

function skipped(mod: ReturnType<typeof fixture>) {
  const ops: string[] = [];
  walkInstructions(mod.functions[1]!.body, (o) => ops.push(o.op));
  return ops.includes("br_on_non_null");
}

it("shares the type check and binds only null, preserving the raw cache, arguments and both miss continuations", () => {
  const mod = fixture(),
    next = onColumns(fuseBoundTypeTests, mod);
  expect(skipped(mod)).toBe(true);
  expect(skipped(next)).toBe(false);
  check(mod);
  check(next);
});
it("reads the entry from a sequence as well, and leaves a block alone that another function has too", () => {
  const mod = fixture();
  const [probe] = mod.functions.slice(1);
  const block = probe!.body[6]!;
  if (block.op !== "block") throw Error("missing read");
  block.body.splice(1, 1, n(0), { op: "sequence.get", type: mod.types.length });
  mod.types.push({ kind: "array", name: "slots", element: { kind: "ref", typeIdx: 1 }, mutable: true });
  mod.functions.push({ name: "other", typeIdx: 3, exported: false, locals: probe!.locals, body: [block] });
  const next = onColumns(fuseBoundTypeTests, mod);
  expect(skipped(next)).toBe(false);
  expect(next.functions[2]!.body).toEqual([block]);
});
it("keeps the original resolution before an effect, overwritten binder input or unrelated store", () => {
  for (const mode of ["effect", "clobber", "partial"]) {
    const mod = fixture(),
      ops = mod.functions[1]!.body;
    if (mode === "effect") ops.splice(7, 0, { op: "global.get", index: 0 }, { op: "drop" });
    if (mode === "clobber") ops[8] = set(1);
    if (mode === "partial") {
      // The method is still on the stack, not in the local consumed by the test.
      ops.splice(
        7,
        ops.length - 7,
        get(3),
        get(3),
        set(4),
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [get(4), { op: "object.is", type: 0 }, { op: "i32.eqz" }, { op: "br_if", depth: 0 }],
        },
        set(4),
        { op: "drop" },
        n(0),
      );
    }
    const next = onColumns(fuseBoundTypeTests, mod);
    expect(skipped(next)).toBe(true);
    expect(WebAssembly.validate(Uint8Array.from(emitGc(next)))).toBe(true);
    if (mode === "effect") check(next);
  }
});
