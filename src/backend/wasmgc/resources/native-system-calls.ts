// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) The rows of `system-calls.ts`. Only a command has a host to ask (`runtime/platform/wasi/system-calls.ts`). */
import { perSystemContract, type SystemContract } from "../../../shared/contracts/system-calls.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

const F64 = { kind: "f64" } as const;

export const SYSTEM_ROWS: Readonly<Record<SystemContract, NativeSourceObjectRow>> = perSystemContract(
  (_contract, arity) => ({
    signature: { params: Array.from({ length: arity }, () => F64), results: [F64] },
    body: () => ({ locals: [], body: [{ op: "unreachable" }] }),
  }),
);
