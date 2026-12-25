// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9314) The rows of `text-copy-abi.ts`. What touches the mailbox is a function of its own, which
 * `runtime/platform/embedder/host-services.ts` connects to the engine; a program without a mailbox does nothing there.
 */
import { FILL_UNITS, SEND_UNITS, TEXT_FROM_MAILBOX, TEXT_TO_MAILBOX } from "../../../shared/contracts/text-copy-abi.js";
import { flattenStringParam } from "../../../runtime/wasmgc/values/string-flatten-bodies.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { stringLayout } from "./native-builtin-function-requests.js";
import type { NativeSourceObjectOwnHelper, NativeSourceObjectRow } from "./native-source-objects.js";

const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

const mailboxHelper = (name: string, more: readonly ValType[]): NativeSourceObjectOwnHelper => ({
  name,
  signature: ({ kernel }, tx) => ({
    params: [{ kind: "ref_null", typeIdx: stringLayout(tx, kernel).nativeStrDataTypeIdx }, ...more],
    results: [],
  }),
  body: () => ({ locals: [], body: [] }),
});

export const TEXT_COPY_ROWS: Readonly<
  Record<typeof TEXT_FROM_MAILBOX | typeof TEXT_TO_MAILBOX, NativeSourceObjectRow>
> = {
  [TEXT_FROM_MAILBOX]: {
    signature: { params: [EXTERNREF], results: [] },
    own: [mailboxHelper(FILL_UNITS, [])],
    body: ({ kernel }, tx, _helpers, [fill]) => {
      const { nativeStrTypeIdx: type } = stringLayout(tx, kernel);
      return {
        locals: [],
        body: [
          { op: "local.get", index: 0 },
          { op: "value.to_object" },
          { op: "object.as", type },
          { op: "record.get", type, field: 2 },
          { op: "call", funcIdx: fill! },
        ],
      };
    },
  },
  [TEXT_TO_MAILBOX]: {
    signature: { params: [EXTERNREF], results: [] },
    own: [mailboxHelper(SEND_UNITS, [I32, I32])],
    body: ({ kernel, flatten }, tx, _helpers, [send]) => {
      const { anyStrTypeIdx, nativeStrTypeIdx: type } = stringLayout(tx, kernel);
      const flat = { op: "local.get", index: 1 } as const;
      const start = { op: "record.get", type, field: 1 } as const;
      return {
        locals: [{ name: "flat", type: { kind: "ref_null", typeIdx: type } }],
        body: [
          ...flattenStringParam(anyStrTypeIdx, flatten.flatten.handle),
          { op: "local.tee", index: 1 },
          { op: "record.get", type, field: 2 },
          flat,
          start,
          flat,
          start,
          flat,
          { op: "record.get", type, field: 0 },
          { op: "i32.add" },
          { op: "call", funcIdx: send! },
        ],
      };
    },
  },
};
