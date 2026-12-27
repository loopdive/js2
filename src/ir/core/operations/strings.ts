// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { CARRIED, READ, READ_I32, type Operations } from "./operation.js";

type StringKind = `string.${"const" | "concat" | "repeat" | "eq" | "len" | "char_at" | "char_code_at"}`;

/** Texts never change, so to look at one reads no memory. */
export const STRING_OPERATIONS: Operations<StringKind> = {
  "string.const": { operands: {}, result: "string", backends: ["linear", "porffor"] },
  "string.concat": { operands: { lhs: CARRIED, rhs: CARRIED }, result: "string", backends: ["linear", "porffor"] },
  // It makes a text of its own, and throws for a count that is negative or infinite.
  "string.repeat": {
    operands: { value: { fate: "read", type: "string" }, count: { fate: "read", type: "f64" } },
    result: "string",
    throws: true,
    backends: ["linear"],
  },
  "string.eq": { operands: { lhs: READ, rhs: READ }, result: "i32", backends: ["linear"] },
  "string.len": { operands: { value: READ }, result: "f64", backends: ["linear", "porffor"] },
  "string.char_at": {
    operands: { value: CARRIED, index: READ_I32 },
    result: "string",
    backends: ["linear", "porffor"],
  },
  "string.char_code_at": {
    operands: { value: READ, index: READ_I32 },
    result: "f64",
    backends: ["linear", "porffor"],
  },
};
