// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import { field } from "./compact-record-storage.js";
import type { HelperLookup } from "./receiver-helper-lookup.js";
import type { HelperSites } from "./receiver-helper-sites.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

const empty = { kind: "empty" } as const;
const miss: Instr = { op: "br_if", depth: 0 };
const eqz: Instr = { op: "i32.eqz" };
const same: Instr = { op: "ref.eq" };

function reads(op: Instr | undefined, index: number) {
  return op?.op === "local.get" && op.index === index;
}

function rejects(op: Instr | undefined) {
  return op?.op === "br_if" && op.depth === 1;
}

// Each probe already proves a four-instruction FindOwn with a non-null
// base and a local key. Require the exact control flow between and around
// the two probes. Nothing after selection of the live cell is consumed.
export function inheritedPair(ops: Instr[], i: number, sites: HelperSites, object: number) {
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
    ops[i + 5]?.op !== "ref.is_null" ||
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
    arm.then[1]?.op !== "ref.is_null" ||
    !rejects(arm.then[2]) ||
    !reads(arm.then[3], parent.index) ||
    attr?.op !== "struct.get" ||
    attr.typeIdx !== object ||
    attr.fieldIdx !== OBJECT_FIELD.flags ||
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

// The own slot is null only for known absence. Insertion and prototype
// changes retire it in place. The parent slot always contains a cell or the
// tombstoned sentinel. Deletion invalidates that cell even on re-insertion.
function warmPair(pair: Pair, slots: NativeReceiverSlots, lookup: HelperLookup, view: number): Instr[] {
  const { owner, parent, key, cell, own, inherited } = pair;
  const { receiver, resolved, slotOf } = lookup;
  const load = (index: number): Instr[] => [get(view), n(index), { op: "array.get", typeIdx: slots.propMap }];
  return [
    get(owner),
    { op: "ref.test", typeIdx: receiver },
    eqz,
    miss,
    get(key),
    { op: "ref.test", typeIdx: slots.hashedString },
    eqz,
    miss,
    get(key),
    { op: "ref.cast", typeIdx: slots.hashedString },
    { op: "global.get", index: own.key },
    { op: "ref.cast", typeIdx: slots.hashedString },
    same,
    eqz,
    miss,
    get(owner),
    { op: "ref.cast", typeIdx: receiver },
    field(receiver, resolved),
    set(view),
    ...load(slotOf(own)),
    { op: "ref.is_null" },
    eqz,
    miss,
    get(parent),
    { op: "ref.is_null" },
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
    ...load(slotOf(inherited)),
    tee(cell),
    field(slots.propEntry, PROP_ENTRY_FIELD.flags),
    n(flags.tombstone),
    { op: "i32.and" },
    miss,
    { op: "br", depth: 1 },
  ];
}

export function readInheritedPair(
  pair: Pair,
  slots: NativeReceiverSlots,
  lookup: HelperLookup,
  view: number,
  rewrite: (ops: Instr[]) => Instr[],
): Instr {
  const { owner, key, cell, own, arm } = pair;
  // Only the two checked exits in the flat parent arm cross the new outer block.
  const then = rewrite(arm.then).map((op) => (op.op === "br_if" ? { ...op, depth: op.depth + 1 } : op));
  return {
    op: "block",
    blockType: empty,
    body: [
      { op: "block", blockType: empty, body: warmPair(pair, slots, lookup, view) },
      get(owner),
      { op: "ref.as_non_null" },
      get(key),
      ...lookup.resolve(own),
      tee(cell),
      { op: "ref.is_null" },
      { ...arm, then },
    ],
  };
}
