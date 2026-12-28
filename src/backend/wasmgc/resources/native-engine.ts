// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10218) The row of `ENGINE`, which QuickJS takes the place of in the finished module (`src/compiler/joined-engine.ts`).
 * A start that gives it a text cannot run while compiling, so this stops it.
 */
import { ENGINE } from "../../../shared/contracts/engine-abi.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

const F64 = { kind: "f64" } as const;

export const ENGINE_ROWS: Readonly<Record<typeof ENGINE, NativeSourceObjectRow>> = {
  [ENGINE]: {
    signature: { params: [F64, F64], results: [F64] },
    body: () => ({ locals: [], body: [{ op: "local.get", index: 1 }, { op: "unreachable" }] }),
  },
};
