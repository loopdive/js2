// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9168) The row of `PAGE_EXCHANGE`. A program that is not connected to a page gets an empty reply. */
import { INTL_EXCHANGE } from "../../../shared/contracts/direct-intl.js";
import { PAGE_EXCHANGE } from "../../../shared/contracts/page-abi.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

const F64 = { kind: "f64" } as const;

export const PAGE_ROWS: Readonly<Record<typeof PAGE_EXCHANGE | typeof INTL_EXCHANGE, NativeSourceObjectRow>> = {
  // An unbound formatter must trap. A lone unreachable would mark this row
  // as dropped before the embedder can attach its imports.
  [INTL_EXCHANGE]: {
    signature: { params: [F64, F64], results: [F64] },
    body: () => ({ locals: [], body: [{ op: "local.get", index: 1 }, { op: "unreachable" }] }),
  },
  [PAGE_EXCHANGE]: {
    signature: { params: [F64], results: [F64] },
    body: () => ({ locals: [], body: [{ op: "f64.const", value: 0 }] }),
  },
};
