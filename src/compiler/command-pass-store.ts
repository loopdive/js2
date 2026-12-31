// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) One ordinary command per CLI invocation. Keep the registration
// independent of the compiler so a completed build can be served without it.
import type { WasmModule } from "../ir/types.js";
import type { LoweredInstr } from "../wasm/model/neutral-instructions.js";
import type { SavedLiterals, SavedSegments } from "../wasm/physical/literal-inputs.js";
import type { NeutralProgram } from "./library-bodies.js";

export type LinearCommand = WasmModule<LoweredInstr>;
type SavedCommand = Partial<Omit<LinearCommand, "dataSegments">> &
  Pick<LinearCommand, "functions" | "globals" | "types"> & {
    dataSegments: SavedSegments;
  };
export type SavedPasses = SavedLiterals &
  ({ readonly changes: Partial<NeutralProgram> } | { readonly linear: SavedCommand });
export type CommandPassStore = (
  input: object,
) => { read(): SavedPasses | undefined; write(result: SavedPasses): void } | undefined;
export let activePassStore: { store: CommandPassStore; linear: boolean } | undefined;

export function storeCommandPasses(store: CommandPassStore, linear = false) {
  const active = { store, linear };
  activePassStore = active;
  return () => {
    if (activePassStore === active) activePassStore = undefined;
  };
}
