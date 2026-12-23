// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { specializeCursorGuards } from "../src/backend/wasmgc/program/cursor-guard-proofs.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import { i32Const as n, localGet as get, localSet as set } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { rewriteChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import { COMPARABLE_OBJECT } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule, type NeutralModule } from "./helpers/neutral-programs.js";

const empty = { kind: "empty" } as const;
const i32 = { kind: "i32" } as const;
const any = { kind: "anyref" } as const;
const eq = { kind: "eqref" } as const;
const ref = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
const nil = (typeIdx: number): NeutralInstr => ({ op: "object.null", type: typeIdx });
const make = (typeIdx: number): NeutralInstr => ({ op: "record.new", type: typeIdx });
const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});
const br = (depth: number): PlainInstr => ({ op: "br_if", depth });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const slots = {
  object: 0,
  propMap: 1,
  propEntry: 2,
  hashedString: 3,
  findOwn: 0,
  cursor: { functions: [1], wordDispatch: 1, sameValue: -1 },
} as NativeReceiverSlots;

function fixture(
  mode: "hit" | "empty" | "wrong" | "readonly" | "accessor" | "tombstone" | "nonkey" | "materialize",
  split = false,
) {
  const mod = neutralModule();
  const struct = (...types: ValType[]) => ({
    kind: "struct" as const,
    fields: types.map((type) => ({ type, mutable: false })),
  });
  mod.types.push(
    struct(eq, ref(1)),
    { kind: "array", element: ref(2), mutable: true },
    struct(eq, eq, i32),
    struct(i32, i32, i32, i32, i32),
    { kind: "func", params: [ref(0), any], results: [ref(2)] },
    { kind: "func", params: [ref(0), any], results: [i32] },
    { kind: "func", params: [], results: [i32] },
  );
  const payload = (bits: number, key: number): NeutralInstr[] => [
    global(key),
    n(77),
    { op: "integer.box" },
    n(bits),
    make(2),
  ];
  mod.globals.push(
    { name: "searches", type: i32, mutable: true, init: [n(0)] },
    { name: "query", type: ref(3), mutable: false, init: [n(0), n(0), n(0), n(0), n(0), make(3)] },
    { name: "other", type: ref(3), mutable: false, init: [n(0), n(0), n(0), n(0), n(0), make(3)] },
    {
      name: "resolved",
      type: ref(2),
      mutable: false,
      init: payload(mode === "readonly" ? 0 : mode === "accessor" ? flags.accessor : flags.writable, 1),
    },
  );
  mod.functions.push({
    name: "find",
    typeIdx: 4,
    locals: [],
    exported: false,
    body: [global(0), n(1), { op: "i32.add" }, { op: "global.set", index: 0 }, global(3)],
  });
  const probe = (depth: number): NeutralInstr[] => [
    get(0),
    { op: "object.non_null" },
    get(1),
    call(0),
    set(2),
    get(2),
    { op: "object.is_null" },
    br(depth),
    get(2),
    field(2, 2),
    n(flags.writable | flags.tombstone | flags.accessor),
    { op: "i32.and" },
    n(flags.writable),
    { op: "i32.ne" },
    br(split ? 0 : depth),
    get(2),
    field(2, 1),
    { op: "object.as", type: -20 },
    { op: "integer.unbox" },
    { op: "return" },
  ];
  mod.functions.push({
    name: "attempt",
    typeIdx: 5,
    locals: [{ name: "saved", type: ref(2) }],
    exported: false,
    body: [
      {
        op: "block",
        blockType: empty,
        body: split ? [{ op: "block", blockType: empty, body: probe(1) }, n(-2), { op: "return" }] : probe(0),
      },
      n(-1),
    ],
  });
  const cell =
    mode === "empty"
      ? [nil(2)]
      : payload(
          mode === "readonly"
            ? 0
            : mode === "accessor"
              ? flags.accessor
              : mode === "tombstone"
                ? flags.tombstone
                : flags.writable,
          mode === "wrong" ? 2 : 1,
        );
  const table: NeutralInstr[] =
    mode === "materialize" ? [nil(1)] : [...cell, { op: "sequence.new_fixed", type: 1, length: 1 }];
  mod.functions.push({
    name: "run",
    typeIdx: 6,
    locals: [],
    exported: true,
    body: [
      { op: "object.null", type: COMPARABLE_OBJECT },
      ...table,
      make(0),
      mode === "nonkey" ? { op: "object.null", type: COMPARABLE_OBJECT } : global(1),
      call(1),
    ],
  });
  mod.exports.push(
    { name: "run", desc: { kind: "func", index: 2 } },
    { name: "searches", desc: { kind: "global", index: 0 } },
  );
  return mod;
}

function execute(mod: NeutralModule) {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  return [(exports.run as () => number)(), (exports.searches as WebAssembly.Global).value];
}
const rewrite = (mod: NeutralModule) => specializeCursorGuards(mod, slots, rewriteChildren);

it("saves the exact descriptor on the fast path and keeps the resolver on every hint miss", () => {
  const hot = rewrite(fixture("hit"));
  // (#8418) The hit publishes its descriptor once the flags are checked, so that the key and flag guards stay adjacent.
  let savedAfterChecks = false;
  walkInstructionDag(hot.functions[1]!.body, (op) => {
    if (op.op !== "block") return;
    savedAfterChecks ||= op.body.some((step, i) => {
      const [cell, save, leave] = op.body.slice(i + 1);
      return (
        step.op === "br_if" &&
        cell?.op === "local.get" &&
        save?.op === "local.set" &&
        save.index === 2 &&
        leave?.op === "br" &&
        leave.depth === 1
      );
    });
  });
  expect(savedAfterChecks).toBe(true);
  for (const mode of ["hit", "empty", "wrong", "readonly", "accessor", "tombstone", "nonkey", "materialize"] as const) {
    const before = fixture(mode);
    const rejected = mode === "readonly" || mode === "accessor";
    expect(execute(before), mode).toEqual([rejected ? -1 : 77, 1]);
    expect(execute(rewrite(before)), mode).toEqual([rejected ? -1 : 77, mode === "hit" ? 0 : 1]);
  }
});

it("keeps the descriptor resolver if absent and reject can leave the probe by different edges", () => {
  const after = rewrite(fixture("readonly", true));
  expect(execute(after)).toEqual([-2, 1]);
  let originalContinuation = false;
  walkInstructionDag(after.functions[1]!.body, (op) => {
    if (op.op === "block" && op.body.some((child) => child.op === "call" && child.funcIdx === 0))
      originalContinuation = true;
  });
  expect(originalContinuation).toBe(true);
});
