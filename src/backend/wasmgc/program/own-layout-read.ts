// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as descriptor } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { localGet as get, localTee as tee, i32Const as n } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

/** Match the ordinaryOperand check from cursorChecks immediately before a
 * descriptor lookup. Callers that move the branches must check their targets. */
export function ordinaryOwnerBefore(ops: readonly NeutralInstr[], at: number, base: number, owner?: number) {
  if (at < 9) return;
  const [raw, test, inverse, miss, load, cast, save, flags, reject] = ops.slice(at - 9, at);
  if (
    raw?.op !== "local.tee" ||
    test?.op !== "object.is" ||
    test.type !== base ||
    test.nullable ||
    inverse?.op !== "i32.eqz" ||
    miss?.op !== "br_if" ||
    load?.op !== "local.get" ||
    load.index !== raw.index ||
    cast?.op !== "object.as" ||
    cast.type !== base ||
    cast.nullable ||
    save?.op !== "local.tee" ||
    (owner !== undefined && save.index !== owner) ||
    flags?.op !== "record.get" ||
    flags.type !== base ||
    flags.field !== OBJECT_FIELD.flags ||
    reject?.op !== "br_if"
  )
    return;
  return { raw, test, inverse, miss, load, cast, save, flags, reject };
}

// Only fuse an adjacent non-null and descriptor check. No operation between
// the raw lookup and the second check can mutate the descriptor or run JS.
export function descriptorUse(ops: NeutralInstr[], start: number, entry: number) {
  const [save, load, nil, absent, again, flags, mask, and, bits, ne, reject] = ops.slice(start, start + 11);
  if (
    save?.op !== "local.set" ||
    load?.op !== "local.get" ||
    load.index !== save.index ||
    nil?.op !== "object.is_null" ||
    absent?.op !== "br_if" ||
    again?.op !== "local.get" ||
    again.index !== save.index ||
    flags?.op !== "record.get" ||
    flags.type !== entry ||
    flags.field !== PROP_ENTRY_FIELD.flags ||
    mask?.op !== "i32.const" ||
    !(mask.value & descriptor.tombstone) ||
    and?.op !== "i32.and" ||
    bits?.op !== "i32.const" ||
    bits.value & descriptor.tombstone ||
    ne?.op !== "i32.ne" ||
    reject?.op !== "br_if"
  )
    return;
  return {
    save,
    check: [flags, mask, and, bits, ne],
    slow: ops.slice(start, start + 11).map((o): NeutralInstr => (o.op === "br_if" ? { ...o, depth: o.depth + 1 } : o)),
  };
}

// Re-resolve a stale entry before assigning the original destination. It may alias the input.
export function readOwnLayout(
  slots: NativeReceiverSlots,
  slot: number,
  view: number,
  cell: number,
  fallback: NeutralInstr[],
  use: ReturnType<typeof descriptorUse>,
  initializedView = false,
): NeutralInstr {
  const empty = { kind: "empty" } as const;
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  // With no consumer guard an absent cell is a valid result. Only a tombstone needs a fresh lookup.
  const check: NeutralInstr[] = use
    ? [miss, get(cell), ...use.check, miss, get(cell), use.save]
    : [
        { op: "i32.eqz" },
        {
          op: "if",
          blockType: empty,
          then: [
            get(cell),
            { op: "record.get", type: slots.propEntry, field: PROP_ENTRY_FIELD.flags },
            n(descriptor.tombstone),
            { op: "i32.and" },
            { op: "br_if", depth: 1 },
          ],
        },
        get(cell),
      ];
  return {
    op: "block",
    blockType: use ? empty : { kind: "val", type: { kind: "ref_null", typeIdx: slots.propEntry } },
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          ...(initializedView ? [] : [get(view), { op: "object.is_null" } as const, miss]),
          get(view),
          n(slot),
          { op: "sequence.get", type: receiverViewType(slots) },
          tee(cell),
          { op: "object.is_null" },
          ...check,
          { op: "br", depth: 1 },
        ],
      },
      ...fallback,
      ...(use?.slow ?? []),
    ],
  };
}
