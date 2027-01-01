// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10218) The row of `ENGINE`, which QuickJS takes the place of in the finished module (`src/compiler/joined-engine.ts`).
 * A start that gives it a text cannot run while compiling, so this stops it.
 */
import { COMPONENT_INVOKE } from "../../../shared/contracts/value-bridge-abi.js";
import { CODEC, ENGINE } from "../../../shared/contracts/engine-abi.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

const F64 = { kind: "f64" } as const;

const request: NativeSourceObjectRow = {
  signature: { params: [F64, F64], results: [F64] },
  body: () => ({ locals: [], body: [{ op: "local.get", index: 1 }, { op: "unreachable" }] }),
};
// Neither an engine nor a component adapter can answer during compile-time initialization.
type Engine = typeof CODEC | typeof ENGINE | typeof COMPONENT_INVOKE;
export const ENGINE_ROWS: Readonly<Record<Engine, NativeSourceObjectRow>> = {
  [CODEC]: request,
  [ENGINE]: request,
  [COMPONENT_INVOKE]: request,
};
