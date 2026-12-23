// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8686) The kernel entry of a built-in accessor function whose algorithm only the program can run
 * (`PROGRAM_ACCESSOR_HALVES`): it calls the program's dispatcher, whose built-in caller tells the function by its object.
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import {
  buildBuiltinFunctionArgument,
  type BuiltinFunctionBodyOperands,
  type BuiltinFunctionDefinition,
} from "./builtin-function-bodies.js";

export const buildProgramAccessorDefinition = (
  d: BuiltinFunctionBodyOperands,
  { half, method, singleton }: { half: "get" | "set"; method: FuncHandle; singleton: number },
): BuiltinFunctionDefinition => ({
  locals: [],
  body: [
    { op: "local.get", index: 0 },
    { op: "global.get", index: singleton },
    { op: "extern.convert_any" },
    ...(half === "set" ? buildBuiltinFunctionArgument(d, 1, 0) : []),
    { op: "call", funcIdx: method },
  ],
});
