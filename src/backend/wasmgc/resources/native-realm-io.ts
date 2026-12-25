// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9157) The rows of the contracts of `host-io.ts`, as a closed program answers them. */
import { HOST_EXIT, HOST_FLUSH, HOST_STATUS } from "../../../shared/contracts/host-io.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

const F64 = { kind: "f64" } as const;
const UNHEARD: NativeSourceObjectRow = {
  signature: { params: [F64], results: [F64] },
  body: () => ({ locals: [], body: [{ op: "f64.const", value: 0 }] }),
};

export const IO_ROWS: Readonly<
  Record<typeof HOST_FLUSH | typeof HOST_EXIT | typeof HOST_STATUS, NativeSourceObjectRow>
> = {
  [HOST_FLUSH]: UNHEARD,
  [HOST_EXIT]: UNHEARD,
  [HOST_STATUS]: UNHEARD,
};
