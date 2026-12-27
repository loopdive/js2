// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9494) One element of a typed array repeated behind itself, by copies of its bytes. */
import { repeatToEnd } from "./doubling-copy.js";
import { i32Local, localGet as get, localSet as set, localSlotTable, localTee as tee } from "./emit-idioms.js";
import {
  carrierLocal,
  carrierOf,
  type Definition,
  elementSize,
  inSharedMemory,
  type RealmBufferOperands,
  slotOf,
} from "./realm-buffer-bodies.js";
import { buildSharedFillLoop } from "./shared-memory-bodies.js";
import { elementStart, liveElementCount } from "./realm-typed-array-bodies.js";

const [TYPED_ARRAY, FROM, TO] = [0, 1, 2];

/**
 * `js.object.typed-array-fill(typedArray, from, to)`: the element at the integer `from` copied to each index behind it
 * and below `to` that the array still has.
 */
export function buildTypedArrayFillDefinition(d: RealmBufferOperands): Definition {
  const { at, locals } = localSlotTable(3, {
    view: carrierLocal(d, "view"),
    size: i32Local("size"),
    // The range in bytes, from the first one of the element at `from`.
    start: i32Local("start"),
    total: i32Local("total"),
    filled: i32Local("filled"),
  });
  const { view, size, start, total, filled } = at;
  return {
    locals,
    body: [
      ...carrierOf(d, TYPED_ARRAY),
      set(view),
      ...elementSize(d, [get(view), slotOf(d, "element")]),
      tee(size),
      set(filled),
      ...elementStart(d, [get(view)], [get(FROM)], get(size)),
      set(start),
      ...liveElementCount(d, [get(view)]),
      { op: "f64.convert_i32_s" },
      get(TO),
      { op: "f64.min" },
      get(FROM),
      { op: "f64.sub" },
      { op: "i32.trunc_sat_f64_s" },
      get(size),
      { op: "i32.mul" },
      set(total),
      ...inSharedMemory(
        d,
        view,
        { kind: "empty" },
        (access) => buildSharedFillLoop(access, { view, size, start, total }),
        repeatToEnd(d.bytesTypeIdx, [get(view), slotOf(d, "data")], { filled, total, start }),
      ),
    ],
  };
}
