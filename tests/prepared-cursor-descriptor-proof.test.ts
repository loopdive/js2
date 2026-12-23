// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import {
  cursorDescriptorSites,
  cursorDescriptorWriters,
} from "../src/backend/wasmgc/program/cursor-descriptor-proof.js";
import type { HelperSites } from "../src/backend/wasmgc/program/receiver-helper-sites.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { asciiTokenRegionOperand } from "../src/shared/contracts/ascii-token-region.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralModule } from "./helpers/neutral-programs.js";

const slots = {
  object: 5,
  propEntry: 6,
  findOwn: 0,
  insert: 1,
  descriptorWriters: { data: 2, accessor: 3, delete: 4, pop: 5 },
} as NativeReceiverSlots;
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const empty = { kind: "empty" } as const;

it("requires four distinct live own cells and no intervening effects", () => {
  const ops: NeutralInstr[] = [];
  const probes = new Map<number, { key: number; proven: boolean }>();
  const sites: HelperSites = Object.assign(new WeakMap([[ops, probes]]), { provenKeys: new Map() });
  const receiver = 31;
  const fields = ["position", "input", "start", "options"] as const;
  const expected = fields.map((field, i) => {
    const at = ops.length;
    const key = 51 + i;
    const cell = 32 + i;
    const writable = i % 2 === 0 ? flags.writable : 0;
    probes.set(at, { key, proven: true });
    ops.push(
      get(receiver),
      { op: "object.non_null" },
      get(asciiTokenRegionOperand(field)),
      call(0),
      set(cell),
      get(cell),
      { op: "object.is_null" },
      { op: "br_if", depth: 0 },
      get(cell),
      { op: "record.get", type: slots.propEntry, field: PROP_ENTRY_FIELD.flags },
      n(flags.accessor | flags.tombstone | writable),
      { op: "i32.and" },
      n(writable),
      { op: "i32.ne" },
      { op: "br_if", depth: 0 },
      get(cell),
    );
    return { at, key };
  });
  const selected = () => cursorDescriptorSites(ops, slots, sites, receiver)?.map(({ at, key }) => ({ at, key }));
  expect(selected()).toEqual(expected);
  probes.set(expected[3]!.at, { key: expected[0]!.key, proven: true });
  expect(selected()).toBeUndefined();
  probes.set(expected[3]!.at, { key: expected[3]!.key, proven: true });
  ops[15] = call(0);
  expect(selected()).toBeUndefined();
  ops[15] = set(receiver);
  expect(selected()).toBeUndefined();
});

it("groups adjacent checked scanner cells with mixed writable and read-only guards", () => {
  const ops: NeutralInstr[] = [];
  const probes = new Map<number, { key: number; proven: boolean; owner?: number }>();
  const sites: HelperSites = Object.assign(new WeakMap([[ops, probes]]), { provenKeys: new Map() });
  const owner = 31;
  const data = flags.accessor | flags.tombstone;
  const starts = [false, true, false].map((writable, i) => {
    const at = ops.length;
    probes.set(at, { key: 51 + i, proven: true });
    const field = 34 + i;
    ops.push(
      get(owner),
      { op: "object.non_null" },
      get(4 + i),
      call(0),
      set(field),
      get(field),
      { op: "object.is_null" },
      { op: "br_if", depth: 0 },
      get(field),
      { op: "record.get", type: slots.propEntry, field: PROP_ENTRY_FIELD.flags },
      n(data | (writable ? flags.writable : 0)),
      { op: "i32.and" },
      ...(writable ? [n(flags.writable), { op: "i32.ne" } as const] : []),
      { op: "br_if", depth: 0 },
      get(field),
      { op: "record.get", type: slots.propEntry, field: PROP_ENTRY_FIELD.value },
      set(41),
    );
    return at;
  });
  const selected = () =>
    cursorDescriptorSites(ops, slots, sites, owner, false)?.map(({ key, writable, end }) => [key, writable, end]);
  expect(selected()).toEqual([
    [51, false, starts[0]! + 13],
    [52, true, starts[1]! + 15],
    [53, false, starts[2]! + 13],
  ]);
  ops[starts[1]! - 1] = call(0);
  expect(selected()).toEqual([
    [52, true, starts[1]! + 15],
    [53, false, starts[2]! + 13],
  ]);
  ops[starts[1]! + 7] = { op: "br_if", depth: 1 };
  expect(selected()).toBeUndefined();
  ops[starts[1]! + 7] = { op: "br_if", depth: 0 };
  probes.set(starts[1]!, { key: 52, proven: true, owner });
  expect(selected()).toBeUndefined();
});

it("invalidates only known descriptor owners and keeps audited exotic pop out of the hot invalidator", () => {
  const mod = neutralModule();
  const write: NeutralInstr = { op: "record.set", type: slots.propEntry, field: PROP_ENTRY_FIELD.flags };
  const fn = (name: string, body: NeutralInstr[]) => ({ name, typeIdx: 0, exported: false, locals: [], body });
  const popGuard: NeutralInstr[] = [
    get(0),
    set(3),
    get(3),
    { op: "record.get", type: slots.object, field: OBJECT_FIELD.flags },
    n(flags.arrayExotic),
    { op: "i32.and" },
    { op: "i32.eqz" },
    { op: "br_if", depth: 0 },
  ];
  mod.functions.push(
    fn("find", []),
    fn("insert", [write]),
    fn("data", [write]),
    fn("accessor", [write]),
    fn("delete", [get(0), tee(2), { op: "object.non_null" }, get(1), call(0), write]),
    fn("pop", [{ op: "block", blockType: empty, body: [...popGuard, write] }]),
  );
  expect(cursorDescriptorWriters(mod, slots)).toEqual(
    new Map([
      [1, 0],
      [2, 0],
      [3, 0],
      [4, 2],
    ]),
  );
  const pop = mod.functions[5]!;
  pop.body = [write, ...pop.body];
  expect(cursorDescriptorWriters(mod, slots)).toBeUndefined();
  pop.body.shift();
  mod.functions.push(fn("unknown", [write]));
  expect(cursorDescriptorWriters(mod, slots)).toBeUndefined();
});
