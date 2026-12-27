// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9387) The row of `HOST_RANDOM`. A program that no host answers gets NaN, which the library takes for no bits. */
import { HOST_RANDOM } from "../../../shared/contracts/host-random.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

export const RANDOM_ROWS: Readonly<Record<typeof HOST_RANDOM, NativeSourceObjectRow>> = {
  [HOST_RANDOM]: {
    signature: { params: [], results: [{ kind: "f64" }] },
    body: () => ({ locals: [], body: [{ op: "f64.const", value: NaN }] }),
  },
};
