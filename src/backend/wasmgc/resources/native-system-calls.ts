import { localGet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { carrierOf, slotOf } from "../../../runtime/wasmgc/values/realm-buffer-bodies.js";
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) The rows of `system-calls.ts`. Only a command has a host to ask (`runtime/platform/wasi/system-calls.ts`). */
import {
  SHARED_MEMORY_COPIES,
  type SystemContract,
  perSystemContract,
  systemContract,
} from "../../../shared/contracts/system-calls.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { realmBufferCarrier } from "./native-realm-buffers.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

const F64 = { kind: "f64" } as const;
const I32 = { kind: "i32" } as const;
const TYPES: Readonly<Record<"number" | "bytes", ValType>> = {
  number: F64,
  bytes: { kind: "externref" },
};
const [ARRAY, FROM, ADDRESS, COUNT] = [0, 1, 2, 3];

/** (#9485) Finds an array's data, for a function that the finished command gives its body. */
const byteCopyRow = (copy: keyof typeof SHARED_MEMORY_COPIES): NativeSourceObjectRow => ({
  signature: { params: [TYPES.bytes, F64, F64, F64], results: [F64] },
  own: [
    {
      name: SHARED_MEMORY_COPIES[copy],
      signature: ({ buffers }) => ({
        params: [{ kind: "ref_null", typeIdx: buffers!.bytes.typeIndex }, I32, I32, I32],
        results: [],
      }),
      body: () => ({ locals: [], body: [] }),
    },
  ],
  body: ({ buffers }, _tx, _helpers, [copied]) => {
    const carrier = realmBufferCarrier(buffers!);
    const integer = (local: number): NeutralInstr[] => [localGet(local), { op: "i32.trunc_sat_f64_u" }];
    return {
      locals: [],
      body: [
        ...carrierOf(carrier, ARRAY),
        slotOf(carrier, "data"),
        ...carrierOf(carrier, ARRAY),
        slotOf(carrier, "byteOffset"),
        ...integer(FROM),
        { op: "i32.add" },
        ...integer(ADDRESS),
        ...integer(COUNT),
        { op: "call", funcIdx: copied! },
        { op: "f64.const", value: 0 },
      ],
    };
  },
});

export const SYSTEM_ROWS: Readonly<Record<SystemContract, NativeSourceObjectRow>> = {
  ...perSystemContract(TYPES, (_contract, params) => ({
    signature: { params, results: [F64] },
    body: () => ({ locals: [], body: [{ op: "unreachable" }] }),
  })),
  [systemContract("load_bytes")]: byteCopyRow("load_bytes"),
  [systemContract("store_bytes")]: byteCopyRow("store_bytes"),
};
