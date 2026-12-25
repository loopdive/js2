// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9168) The row of `PAGE_EXCHANGE`. A program that is not connected to a page gets an empty reply. */
import { PAGE_EXCHANGE } from "../../../shared/contracts/page-abi.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

const F64 = { kind: "f64" } as const;

export const PAGE_ROWS: Readonly<Record<typeof PAGE_EXCHANGE, NativeSourceObjectRow>> = {
  [PAGE_EXCHANGE]: {
    signature: { params: [F64], results: [F64] },
    body: () => ({ locals: [], body: [{ op: "f64.const", value: 0 }] }),
  },
};
