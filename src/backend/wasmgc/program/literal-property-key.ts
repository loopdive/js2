// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { GlobalDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** Only an immutable global that constructs the exact hashed string is a stable key identity. */
export function literalPropertyKey(global: GlobalDef<NeutralInstr> | undefined, hashedString: number): boolean {
  const make = global?.init.at(-1);
  return !global?.mutable && make?.op === "record.new" && make.type === hashedString;
}
