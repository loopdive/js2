// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9725) The bodies of an immutable ArrayBuffer beside the buffers' own (`realm-buffer-bodies.ts`): how one is cut from
 * another buffer, and the question that every write asks. Its element slot says what it is, so no carrier has a field
 * more, and only a realm that can make one asks.
 */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const as i32, localGet as get, localSet as set } from "./emit-idioms.js";
import {
  IMMUTABLE,
  REALM_BUFFER_LITERALS,
  byteBufferOn,
  carrierLocal,
  carrierOf,
  detached,
  detachedTypeErrorWhere,
  immutable,
  rangeErrorAbove,
  slotOf,
  viewedBuffer,
  type CarrierOperands,
  type Definition,
  type RealmBufferOperands,
} from "./realm-buffer-bodies.js";

/**
 * (#9725) `js.object.buffer-slice-immutable(buffer, from, count, to) -> buffer`: sliceToImmutable from its second
 * detachment check on: an immutable buffer of the `count` bytes at the index `from`, the RangeError where the buffer no
 * longer reaches the index `to`.
 */
export function buildImmutableSliceDefinition(d: RealmBufferOperands): Definition {
  const [from, count, to, buffer, data, length] = [1, 2, 3, 4, 5, 6];
  return {
    locals: [
      carrierLocal(d, "buffer"),
      { name: "data", type: { kind: "ref_null", typeIdx: d.bytesTypeIdx } },
      { name: "length", type: { kind: "i32" } },
    ],
    body: [
      ...carrierOf(d, 0),
      set(buffer),
      ...detachedTypeErrorWhere(d, detached(d, [get(buffer)])),
      ...rangeErrorAbove(d, to, [get(buffer), slotOf(d, "byteLength")], REALM_BUFFER_LITERALS.allocation),
      get(count),
      { op: "i32.trunc_sat_f64_s" },
      { op: "local.tee", index: length },
      { op: "sequence.new_default", type: d.bytesTypeIdx },
      { op: "local.tee", index: data },
      i32(0),
      get(buffer),
      slotOf(d, "data"),
      get(from),
      { op: "i32.trunc_sat_f64_s" },
      get(length),
      { op: "sequence.copy", to: d.bytesTypeIdx, from: d.bytesTypeIdx },
      ...byteBufferOn(d, "arrayBuffer", [get(data)], [get(length)], [i32(IMMUTABLE)]),
    ],
  };
}

/** (#9725) `then` where the view carrier `view` pushes is on an immutable buffer, in a realm that can make one. */
export const whereViewsImmutable = (d: CarrierOperands, view: NeutralInstr[], then: NeutralInstr[]): NeutralInstr[] =>
  d.immutables ? [...immutable(d, viewedBuffer(d, view)), { op: "if", blockType: { kind: "empty" }, then }] : [];

/** (#9725) `js.object.buffer-is-immutable(object) -> immutable`: of a buffer, or of the one that a view is on. */
export function buildIsImmutableDefinition(d: RealmBufferOperands): Definition {
  const object = carrierOf(d, 0);
  return {
    locals: [],
    body: [
      ...object,
      slotOf(d, "buffer"),
      { op: "object.is_null" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: immutable(d, object),
        else: immutable(d, viewedBuffer(d, object)),
      },
    ],
  };
}
