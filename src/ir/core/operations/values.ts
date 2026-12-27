// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { CARRIED, CONVERTED, OPAQUE, READ, READ_I32, type Operations } from "./operation.js";

/**
 * Constants, numbers, and calls. What an operator, an intrinsic or a callee does itself is in `number-operators.ts`,
 * `intrinsics.ts` and `call-effects.ts`. The readers ask there, and not here for the fates of `binary` or the backends of
 * `const`, `binary` and `unary`, of which each backend has some.
 */
export const VALUE_OPERATIONS: Operations<"const" | "call" | "intrinsic" | "binary" | "unary" | "select" | "raw.wasm"> =
  {
    const: { operands: {}, backends: ["linear", "bytecode", "porffor"] },
    call: { operands: { args: OPAQUE }, runsCode: true, backends: ["linear", "bytecode", "porffor"] },
    intrinsic: { operands: { args: CONVERTED }, backends: ["linear"] },
    binary: { operands: { lhs: READ, rhs: READ }, backends: ["linear", "bytecode", "porffor"] },
    unary: { operands: { rand: READ }, backends: ["linear", "bytecode", "porffor"] },
    select: {
      operands: { condition: READ_I32, whenTrue: CARRIED, whenFalse: CARRIED },
      backends: ["linear", "bytecode", "porffor"],
    },
    // Any Wasm, also an assignment to a local variable.
    "raw.wasm": { operands: {}, result: "none", runsCode: true, anySlots: true, backends: [] },
  };
