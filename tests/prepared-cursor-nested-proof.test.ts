// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { nestedCursorSites, type NestedReceiverPlan } from "../src/backend/wasmgc/program/nested-receiver-fields.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import { cursorChecks, type CursorOperands } from "../src/runtime/wasmgc/values/ascii-cursor-checks.js";
import { localGet as get, localSet as set, recordGet } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { asciiTokenRegionOperand as operand } from "../src/shared/contracts/ascii-token-region.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralModule } from "./helpers/neutral-programs.js";

function fixture(change = "") {
  const mod = neutralModule();
  for (let i = 0; i < 9; i++) mod.functions.push({ name: "stub", typeIdx: 0, locals: [], body: [], exported: false });
  const slots = {
    object: 1,
    propMap: 2,
    propEntry: 3,
    findOwn: 4,
    state: 0,
    fieldTest: { truth: 5, boolean: 6, falseGlobal: 7 },
  } as NativeReceiverSlots;
  const root = 10,
    left = 11,
    right = 12;
  const keys = new Map([
    [operand("options"), root],
    [operand("locations"), left],
    [operand("version"), right],
  ]);
  const plan: NestedReceiverPlan = {
    root,
    rootSlot: 2,
    marker: 3,
    fields: new Map([
      [left, 4],
      [right, 5],
    ]),
    fused: 6,
    owner: { marker: 3, object: 1, stores: new WeakMap(), guards: new WeakMap() },
  };
  const cell = 51,
    raw = 52,
    owner = 53;
  const probe = cursorChecks(
    {
      kernel: { objectTypeIdx: slots.object, entryTypeIdx: slots.propEntry, findOrdinary: slots.findOwn },
    } as CursorOperands,
    { raw, receiver: 0, parent: 50, property: cell, originalMethods: undefined },
  );
  const ops: NeutralInstr[] = [
    get(cell),
    recordGet(3, 1),
    ...probe.ordinaryOperand(owner),
    ...probe.readData(owner, operand("locations")),
    set(change === "liveRaw" ? 54 : raw),
  ];
  if (change === "call") ops.push({ op: "call", funcIdx: 8 });
  if (change === "rebind") ops.push(get(0), set(owner));
  ops.push(...probe.readData(owner, operand("version")));
  if (change === "liveOwner")
    ops.push({ op: "block", blockType: { kind: "empty" }, body: [get(owner), { op: "drop" }] });
  const source = {
    end: 0,
    key: change === "other" ? 9 : root,
    use: { save: { index: change === "scratch" ? 55 : cell } },
  };
  let local = 56;
  const result = nestedCursorSites(mod, slots, plan, ops, keys, 0, () => local++, 0, source);
  return { result, plan, mod };
}

it("reuses just the two live cells and leaves the cold retry and both exits intact", () => {
  const { result, plan, mod } = fixture();
  expect(plan.proof?.live).toEqual(new Set([11, 12]));
  expect(plan.proof?.predicates.size).toBe(0);
  expect(mod.globals[plan.proof!.active]!.init[0]?.op).toBe("object.null");
  const fast = result?.sites.get(0)?.(60);
  const check = fast?.at(-1);
  if (check?.op !== "if") throw Error("missing view proof");
  expect(check.then.filter((op) => op.op === "sequence.get")).toHaveLength(2);
  expect(check.then.some((op) => op.op === "call" || op.op === "record.get")).toBe(false);
  expect(check.else?.filter((op) => op.op === "br_if")).toEqual([
    { op: "br_if", depth: 1 },
    { op: "br_if", depth: 1 },
  ]);
  const loop = check.else?.find((op) => op.op === "loop");
  const retry = loop?.body.find((op) => op.op === "if");
  expect(retry?.then.filter((op) => op.op === "br_if")).toEqual([
    { op: "br_if", depth: 3 },
    { op: "br_if", depth: 3 },
  ]);
  expect(retry?.then.at(-1)).toEqual({ op: "br", depth: 1 });
});

it("retains the original owner when provenance, private scratch space or effect safety fails", () => {
  for (const change of ["liveRaw", "liveOwner", "other", "scratch", "call", "rebind"]) {
    const { result, plan } = fixture(change);
    expect(plan.proof, change).toBeUndefined();
    if (change === "call" || change === "rebind") expect(result, change).toBeUndefined();
    else expect(result?.sites.has(11), change).toBe(true);
  }
});
