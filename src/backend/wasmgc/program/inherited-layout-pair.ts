// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { field } from "./compact-record-storage.js";
import type { HelperLookup } from "./receiver-helper-lookup.js";
import type { HelperSites } from "./receiver-helper-sites.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

const empty = { kind: "empty" } as const;
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const eqz: NeutralInstr = { op: "i32.eqz" };
const same: NeutralInstr = { op: "object.same" };

function reads(op: NeutralInstr | undefined, index: number) {
  return op?.op === "local.get" && op.index === index;
}

function rejects(op: NeutralInstr | undefined) {
  return op?.op === "br_if" && op.depth === 1;
}

// Each probe already proves a four-instruction FindOwn with a non-null
// base and a local key. Require the exact control flow between and around
// the two probes. Nothing after selection of the live cell is consumed.
export function inheritedPair(ops: NeutralInstr[], i: number, sites: HelperSites, object: number) {
  const own = sites.get(ops)?.get(i);
  const owner = ops[i],
    key = ops[i + 2],
    saved = ops[i + 4],
    arm = ops[i + 6];
  if (
    !own ||
    own.owner !== undefined ||
    owner?.op !== "local.get" ||
    key?.op !== "local.get" ||
    saved?.op !== "local.tee" ||
    ops[i + 5]?.op !== "object.is_null" ||
    arm?.op !== "if" ||
    arm.else ||
    arm.blockType.kind !== "empty" ||
    arm.then.length !== 11
  )
    return;
  const parent = arm.then[0],
    attr = arm.then[4],
    last = arm.then[10];
  const inherited = sites.get(arm.then)?.get(6);
  if (
    parent?.op !== "local.get" ||
    arm.then[1]?.op !== "object.is_null" ||
    !rejects(arm.then[2]) ||
    !reads(arm.then[3], parent.index) ||
    attr?.op !== "record.get" ||
    attr.type !== object ||
    attr.field !== OBJECT_FIELD.flags ||
    !rejects(arm.then[5]) ||
    !reads(arm.then[6], parent.index) ||
    inherited?.owner !== owner.index ||
    inherited.key !== own.key ||
    !reads(arm.then[8], key.index) ||
    last?.op !== "local.set" ||
    last.index !== saved.index ||
    new Set([owner.index, parent.index, key.index, saved.index]).size !== 4
  )
    return;
  return { owner: owner.index, parent: parent.index, key: key.index, cell: saved.index, own, inherited, arm };
}

type Pair = NonNullable<ReturnType<typeof inheritedPair>>;

// A successful pair proves the current parent, its flags and the private
// receiver vector. SameValue compares primitive contents or reference identity
// without executing user code. No other call, store or join carries this proof.
export function preservesPair(
  op: NeutralInstr,
  pair: Pair,
  pureCall: (op: Extract<NeutralInstr, { op: "call" }>) => boolean,
) {
  switch (op.op) {
    case "local.set":
    case "local.tee":
      return op.index !== pair.owner && op.index !== pair.parent;
    case "call":
      return pureCall(op);
    case "local.get":
    case "object.is_null":
    case "br_if":
    case "record.get":
    case "i32.const":
    case "i32.and":
    case "i32.ne":
    case "i32.eqz":
    case "object.is":
    case "object.as":
    case "value.to_object":
      return true;
    default:
      return false;
  }
}

export function checkReceiverParent(owner: number, parent: number, slots: NativeReceiverSlots): NeutralInstr[] {
  return [
    get(parent),
    { op: "object.is_null" },
    miss,
    get(parent),
    field(slots.object, OBJECT_FIELD.flags),
    miss,
    get(owner),
    field(slots.object, OBJECT_FIELD.proto),
    get(parent),
    same,
    eqz,
    miss,
  ];
}

// The own slot is null only for known absence. Insertion and prototype
// changes retire it in place. The parent slot always contains a cell or the
// tombstoned sentinel. Deletion invalidates that cell even on re-insertion.
function warmPair(
  pair: Pair,
  slots: NativeReceiverSlots,
  lookup: HelperLookup,
  view: number,
  reuse: boolean,
  parentValid: number,
  check: NeutralInstr[] | undefined,
  dispatchParent: number | undefined,
): NeutralInstr[] {
  const { owner, parent, key, cell, own, inherited } = pair;
  const { slotOf } = lookup;
  const load = (index: number): NeutralInstr[] => [
    get(view),
    n(index),
    { op: "sequence.get", type: receiverViewType(slots) },
  ];
  const checkParent: NeutralInstr[] =
    dispatchParent !== undefined
      ? [get(dispatchParent), eqz, miss]
      : reuse
        ? [get(parentValid), eqz, miss]
        : checkReceiverParent(owner, parent, slots);
  return [
    get(view),
    { op: "object.is_null" },
    miss,
    ...(own.proven
      ? []
      : ([
          get(key),
          { op: "object.is", type: slots.hashedString },
          eqz,
          miss,
          get(key),
          { op: "object.as", type: slots.hashedString },
          { op: "global.get", index: own.key },
          { op: "object.as", type: slots.hashedString },
          same,
          eqz,
          miss,
        ] as NeutralInstr[])),
    ...load(slotOf(own)),
    { op: "object.is_null" },
    eqz,
    miss,
    ...checkParent,
    ...load(slotOf(inherited)),
    tee(cell),
    ...(check ?? [
      field(slots.propEntry, PROP_ENTRY_FIELD.flags),
      n(flags.tombstone),
      { op: "i32.and" } as NeutralInstr,
    ]),
    miss,
    n(1),
    set(parentValid),
    { op: "br", depth: 1 },
  ];
}

type DescriptorUse = { check: NeutralInstr[]; slow: NeutralInstr[] };

export function resolveInheritedPair(
  pair: Pair,
  lookup: HelperLookup,
  rewrite: (ops: NeutralInstr[]) => NeutralInstr[],
  use: DescriptorUse | undefined,
): NeutralInstr[] {
  const { owner, key, cell, own, arm } = pair;
  // Only the two checked exits in the flat parent arm cross the new outer block.
  const then = rewrite(arm.then).map((op) => (op.op === "br_if" ? { ...op, depth: op.depth + 1 } : op));
  return [
    get(owner),
    { op: "object.non_null" },
    get(key),
    ...lookup.resolve(own),
    tee(cell),
    { op: "object.is_null" },
    { ...arm, then },
    ...(use?.slow.slice(1) ?? []),
  ];
}

export function readInheritedPair(
  pair: Pair,
  slots: NativeReceiverSlots,
  lookup: HelperLookup,
  view: number,
  rewrite: (ops: NeutralInstr[]) => NeutralInstr[],
  reuse: boolean,
  use: DescriptorUse | undefined,
  parentValid: number,
  dispatchParent?: number,
): NeutralInstr {
  const fallback = resolveInheritedPair(pair, lookup, rewrite, use);
  return {
    op: "block",
    blockType: empty,
    body: [
      {
        op: "block",
        blockType: empty,
        body: warmPair(pair, slots, lookup, view, reuse, parentValid, use?.check, dispatchParent),
      },
      // A slow own hit need not prove anything about the prototype.
      n(0),
      set(parentValid),
      ...fallback,
    ],
  };
}
