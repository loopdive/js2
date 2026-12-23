// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8692) The bodies of an ArrayBuffer whose byte length varies (§25.1.3.1, §25.1.6.5), beside the buffers' own
 * (`realm-buffer-bodies.ts`). Its byte array has the maximum length from the start, so a view keeps the array it was
 * made on; the byte length moves within it, and the bytes past it are zero. A view asks for its window at each access
 * ({@link buildViewByteLengthDefinition}), in a realm that can make such a buffer only.
 */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const as i32, localGet as get, localSet as set } from "./emit-idioms.js";
import {
  MAX_BYTE_LENGTH,
  REALM_BUFFER_LITERALS,
  byteBufferOf,
  byteBufferOn,
  carrierLocal,
  carrierOf,
  clearTail,
  detached,
  detachedTypeErrorWhere,
  elementSize,
  maxLength,
  rangeErrorAbove,
  rangeErrorWhere,
  resizable,
  setSlot,
  slotOf,
  viewedBuffer,
  type CarrierOperands,
  type Definition,
  type RealmBufferOperands,
} from "./realm-buffer-bodies.js";

const empty = { kind: "empty" } as const;

/**
 * (#8692) `(view) -> byteLength`: the byte length a view has now, a whole number of its elements, -1 where it is out
 * of bounds. A view that follows its buffer ends with it; any other keeps the length it was made with.
 */
export function buildViewByteLengthDefinition(d: CarrierOperands): Definition {
  const [view, rest, length] = [0, 1, 2];
  return {
    locals: [
      { name: "rest", type: { kind: "i32" } },
      { name: "length", type: { kind: "i32" } },
    ],
    body: [
      ...detached(d, viewedBuffer(d, [get(view)])),
      { op: "if", blockType: empty, then: [i32(-1), { op: "return" }] },
      // The buffer's bytes past the view's offset: negative where the offset is out of bounds.
      ...viewedBuffer(d, [get(view)]),
      slotOf(d, "byteLength"),
      get(view),
      slotOf(d, "byteOffset"),
      { op: "i32.sub" },
      set(rest),
      get(view),
      slotOf(d, "byteLength"),
      set(length),
      get(rest),
      i32(0),
      { op: "i32.lt_s" },
      get(length),
      get(rest),
      { op: "i32.gt_s" },
      { op: "i32.or" },
      { op: "if", blockType: empty, then: [i32(-1), { op: "return" }] },
      get(length),
      get(rest),
      get(rest),
      ...elementSize([get(view), slotOf(d, "element")]),
      { op: "i32.rem_u" },
      { op: "i32.sub" },
      get(length),
      i32(0),
      { op: "i32.ge_s" },
      { op: "select" },
    ],
  };
}

/**
 * `js.object.create-resizable-array-buffer(byteLength, maxByteLength) -> buffer`: AllocateArrayBuffer (§25.1.3.1) of an
 * index under a maximum, the RangeError where the length passes it or it is too long; a fixed length where it is NaN.
 */
export function buildResizableBufferCreateDefinition(d: RealmBufferOperands): Definition {
  const [byteLength, maximum] = [0, 1];
  const asI32 = (local: number): NeutralInstr[] => [get(local), { op: "i32.trunc_sat_f64_s" }];
  return {
    locals: [],
    body: [
      // False for a maximum of NaN.
      ...rangeErrorWhere(d, [get(byteLength), get(maximum), { op: "f64.gt" }], REALM_BUFFER_LITERALS.allocation),
      ...rangeErrorAbove(d, byteLength, [i32(MAX_BYTE_LENGTH)], REALM_BUFFER_LITERALS.allocation),
      ...rangeErrorAbove(d, maximum, [i32(MAX_BYTE_LENGTH)], REALM_BUFFER_LITERALS.allocation),
      get(maximum),
      get(maximum),
      { op: "f64.ne" },
      { op: "if", blockType: empty, then: [...byteBufferOf(d, "arrayBuffer", asI32(byteLength)), { op: "return" }] },
      ...byteBufferOn(
        d,
        "arrayBuffer",
        [...asI32(maximum), { op: "sequence.new_default", type: d.bytesTypeIdx }],
        asI32(byteLength),
        [i32(1)],
      ),
    ],
  };
}

/** `js.object.require-resizable-array-buffer(buffer)`: the TypeError where the ArrayBuffer has a fixed length. */
export function buildRequireResizableDefinition(d: RealmBufferOperands): Definition {
  return {
    locals: [],
    body: [
      ...resizable(d, carrierOf(d, 0)),
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: d.throwTypeError(REALM_BUFFER_LITERALS.receiver) },
    ],
  };
}

/**
 * `js.object.resize-array-buffer(buffer, newByteLength)`: `resize` (§25.1.6.5 steps 4-12) of a resizable ArrayBuffer to
 * an index, the TypeError where it is detached and the RangeError where the index passes its maximum.
 */
export function buildBufferResizeDefinition(d: RealmBufferOperands): Definition {
  const [byteLength, buffer, data, length] = [1, 2, 3, 4];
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
      get(buffer),
      slotOf(d, "data"),
      set(data),
      ...rangeErrorAbove(d, byteLength, maxLength(d, data), REALM_BUFFER_LITERALS.allocation),
      get(byteLength),
      { op: "i32.trunc_sat_f64_s" },
      set(length),
      ...clearTail(d, [get(buffer)], length),
      get(buffer),
      get(length),
      setSlot(d, "byteLength"),
    ],
  };
}

/** `js.object.view-tracks-length(view) -> tracks`: whether the view follows its buffer's length. */
export function buildViewTracksLengthDefinition(d: CarrierOperands): Definition {
  return { locals: [], body: [...carrierOf(d, 0), slotOf(d, "byteLength"), i32(0), { op: "i32.lt_s" }] };
}

/**
 * `js.object.view-fixed-length(typedArray) -> fixed`: IsTypedArrayFixedLength (§10.4.5.2): neither it nor its buffer
 * varies in length, and a view that follows its buffer is on a resizable one.
 */
export function buildViewFixedLengthDefinition(d: CarrierOperands): Definition {
  return { locals: [], body: [...resizable(d, viewedBuffer(d, carrierOf(d, 0))), { op: "i32.eqz" }] };
}
