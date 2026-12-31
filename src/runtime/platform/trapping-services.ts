// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr } from "../../wasm/model/instructions.js";
import type { PackedStorage } from "../../wasm/physical/packed-code.js";
import { contractPosition } from "./host-functions.js";

export interface AnsweredContract {
  readonly contract: string;
  /** What it answers while the compiler runs the start, where that does not depend on the host. */
  readonly whileCompiling?: Instr[];
}

/** `program` that traps where it asks its host: what depends on the answer cannot run while compiling. */
export function trappingOn(program: PackedStorage, contracts: Iterable<AnsweredContract>): PackedStorage {
  const functions = [...program.functions];
  for (const { contract, whileCompiling = [{ op: "unreachable" } as const] } of contracts) {
    const at = contractPosition(program, contract);
    if (at !== undefined) functions[at] = { ...functions[at]!, locals: [], list: program.code.pack(whileCompiling) };
  }
  return { ...program, functions };
}
