// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9314) The rows of `text-copy-abi.ts`. What depends on the embedder or on the memory is a function of its own, which
 * `runtime/platform/embedder/host-services.ts` or `runtime/platform/text-memory.ts` gives its body in the finished module.
 */
import {
  FILL_UNITS,
  SEND_UNITS,
  TEXT_ADDRESS,
  TEXT_FROM_MAILBOX,
  TEXT_TO_MAILBOX,
  UNITS_ADDRESS,
} from "../../../shared/contracts/text-copy-abi.js";
import { flatStringUnits } from "../../../runtime/wasmgc/values/string-char-code-bodies.js";
import { flattenStringParam } from "../../../runtime/wasmgc/values/string-flatten-bodies.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { stringLayout } from "./native-builtin-function-requests.js";
import type {
  NativeSourceObjectDependencies,
  NativeSourceObjectOwnHelper,
  NativeSourceObjectRow,
} from "./native-source-objects.js";

const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;

/** `(units, …more) -> result`: only a place for the body that the finished module gets. */
export const unitsHelper = (
  name: string,
  more: readonly ValType[],
  result?: { readonly type: ValType; readonly unused: NeutralInstr },
): NativeSourceObjectOwnHelper => ({
  name,
  signature: ({ kernel }, tx) => ({
    params: [{ kind: "ref_null", typeIdx: stringLayout(tx, kernel).nativeStrDataTypeIdx }, ...more],
    results: result ? [result.type] : [],
  }),
  body: () => ({ locals: [], body: result ? [result.unused] : [] }),
});

/** The string that is param 0 as a flat one in the local at `index`, and the reads of its parts. */
export function flatString(
  { kernel, flatten }: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
  index = 1,
) {
  const { anyStrTypeIdx, nativeStrTypeIdx: type } = stringLayout(tx, kernel);
  const field = (field: number): NeutralInstr[] => [
    { op: "local.get", index },
    { op: "record.get", type, field },
  ];
  const start = field(1);
  const open: NeutralInstr[] = [
    ...flattenStringParam(anyStrTypeIdx, flatten.flatten.handle),
    { op: "local.set", index },
  ];
  return {
    local: { name: "flat", type: { kind: "ref_null", typeIdx: type } } as const,
    unitsAndStart: [...open, ...field(2), ...start],
    start,
    length: field(0),
  };
}

export const TEXT_COPY_ROWS: Readonly<
  Record<typeof TEXT_ADDRESS | typeof TEXT_FROM_MAILBOX | typeof TEXT_TO_MAILBOX, NativeSourceObjectRow>
> = {
  [TEXT_ADDRESS]: {
    signature: { params: [EXTERNREF], results: [F64] },
    own: [unitsHelper(UNITS_ADDRESS, [I32], { type: F64, unused: { op: "f64.const", value: 0 } })],
    body: (dependencies, tx, _helpers, [address]) => {
      const { local, unitsAndStart } = flatString(dependencies, tx);
      return { locals: [local], body: [...unitsAndStart, { op: "call", funcIdx: address! }] };
    },
  },
  [TEXT_FROM_MAILBOX]: {
    signature: { params: [EXTERNREF], results: [] },
    own: [unitsHelper(FILL_UNITS, [])],
    body: ({ kernel }, tx, _helpers, [fill]) => ({
      locals: [],
      body: [...flatStringUnits(stringLayout(tx, kernel)), { op: "call", funcIdx: fill! }],
    }),
  },
  [TEXT_TO_MAILBOX]: {
    signature: { params: [EXTERNREF], results: [] },
    own: [unitsHelper(SEND_UNITS, [I32, I32])],
    body: (dependencies, tx, _helpers, [send]) => {
      const { local, unitsAndStart, start, length } = flatString(dependencies, tx);
      return {
        locals: [local],
        body: [...unitsAndStart, ...start, ...length, { op: "i32.add" }, { op: "call", funcIdx: send! }],
      };
    },
  },
};
