// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { FuncTypeDef, GlobalDef } from "../../wasm/model/module-records.js";

/** What the linear backend appends to the program it lowers. Each call returns the new index. */
export interface ModuleSink {
  addFunction(name: string, type: FuncTypeDef, locals: ValType[], body: Instr[]): number;
  addGlobal(global: GlobalDef): number;
}
