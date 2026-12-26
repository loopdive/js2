// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) The rows of `system-calls.ts`. Only a command has a host to ask (`runtime/platform/wasi/system-calls.ts`). */
import {
  perSystemContract,
  SHARED_MEMORY_COPIES,
  type SystemContract,
  type SystemParameter,
} from "../../../shared/contracts/system-calls.js";
import { localGet, localTee } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { carrierOf, slotOf } from "../../../runtime/wasmgc/values/realm-buffer-bodies.js";
import { liveElementCount } from "../../../runtime/wasmgc/values/realm-typed-array-bodies.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { realmBufferCarrier } from "./native-realm-buffers.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

const F64 = { kind: "f64" } as const;
const I32 = { kind: "i32" } as const;
const TYPES: Readonly<Record<SystemParameter, ValType>> = { number: F64, bytes: { kind: "externref" } };
const [ARRAY, FROM, ADDRESS, COUNT, COPIED] = [0, 1, 2, 3, 4];

/**
 * (#9485) Finds an array's data, for the function `copy` that the finished command gives its body. That one tests no
 * bounds, and what the library takes for the array's length may come from the program, so the count is limited here.
 */
const byteCopyRow = (copy: string, params: ValType[]): NativeSourceObjectRow => ({
  signature: { params, results: [F64] },
  own: [
    {
      name: copy,
      signature: ({ buffers }) => ({
        params: [{ kind: "ref_null", typeIdx: buffers!.bytes.typeIndex }, I32, I32, I32],
        results: [],
      }),
      body: () => ({ locals: [], body: [] }),
    },
  ],
  body: ({ buffers }, _tx, _helpers, [copied]) => {
    const carrier = realmBufferCarrier(buffers!);
    const view = carrierOf(carrier, ARRAY);
    const toInteger: NeutralInstr = { op: "i32.trunc_sat_f64_u" };
    return {
      locals: [{ name: "copied", type: I32 }],
      body: [
        ...view,
        slotOf(carrier, "data"),
        ...view,
        slotOf(carrier, "byteOffset"),
        localGet(FROM),
        toInteger,
        { op: "i32.add" },
        localGet(ADDRESS),
        toInteger,
        ...liveElementCount(carrier, view),
        { op: "f64.convert_i32_u" },
        localGet(FROM),
        { op: "f64.sub" },
        localGet(COUNT),
        { op: "f64.min" },
        // Below 0 it is 0.
        toInteger,
        localTee(COPIED),
        { op: "call", funcIdx: copied! },
        localGet(COPIED),
        { op: "f64.convert_i32_u" },
      ],
    };
  },
});

export const SYSTEM_ROWS: Readonly<Record<SystemContract, NativeSourceObjectRow>> = perSystemContract(
  TYPES,
  (name, params) =>
    name === "load_bytes" || name === "store_bytes"
      ? byteCopyRow(SHARED_MEMORY_COPIES[name], params)
      : { signature: { params, results: [F64] }, body: () => ({ locals: [], body: [{ op: "unreachable" }] }) },
);
