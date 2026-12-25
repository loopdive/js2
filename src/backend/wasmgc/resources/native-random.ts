// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The row of `HOST_RANDOM`: a program that no host answers traps, before it has given out any bits. */
import { HOST_RANDOM } from "../../../shared/contracts/host-random.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

export const RANDOM_ROWS: Readonly<Record<typeof HOST_RANDOM, NativeSourceObjectRow>> = {
  [HOST_RANDOM]: {
    signature: { params: [], results: [{ kind: "f64" }] },
    // A body of `unreachable` alone is the sign of a function that nothing calls (`isDropped`).
    body: () => ({ locals: [], body: [{ op: "unreachable" }, { op: "return" }] }),
  },
};
