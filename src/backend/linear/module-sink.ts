// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { FuncTypeDef, GlobalDef } from "../../wasm/model/module-records.js";

/** What the linear backend appends to the program it lowers. Each call returns an index. */
export interface ModuleSink {
  /** The function of that name, written when it is asked for the first time. */
  helper(name: string, params: ValType[], results: ValType[], locals: ValType[], body: () => Instr[]): number;
  /**
   * A `helper` that reads the program's globals, only to find the objects that must stay. It is written again when fewer of
   * them can change.
   */
  rootVisitor: ModuleSink["helper"];
  /** The `i32` of that name that all code shares, made when it is asked for the first time. */
  variable(name: string, init: number): number;
  hasVariable(name: string): boolean;
  addGlobal(global: GlobalDef): number;
  /** The type of a function or block. */
  signature(declared: FuncTypeDef): number;
}
