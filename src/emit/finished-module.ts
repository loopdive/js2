// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { WasmModule } from "../ir/types.js";
import type { Instr } from "../wasm/model/instructions.js";
import type { LoweredInstr } from "../wasm/model/neutral-instructions.js";
import { type Packed, PackedCode } from "../wasm/physical/packed-code.js";

export type PackedModule = Packed<WasmModule<LoweredInstr>>;
/** (#10007) What can be written as a binary or as text: a module with instruction objects, or with columns. */
export type FinishedModule = WasmModule<LoweredInstr> | PackedModule;

const isPacked = (module: FinishedModule): module is PackedModule => "code" in module;

/** `keepsPositions`: whether a source map is wanted. */
export function packed(module: FinishedModule, keepsPositions: boolean): PackedModule {
  if (isPacked(module)) return module;
  const code = new PackedCode(keepsPositions);
  const functions = module.functions.map(({ body, ...fn }) => ({ ...fn, list: code.pack(body) }));
  return { ...module, code, functions };
}

export function unpacked(module: FinishedModule): WasmModule<LoweredInstr> {
  if (!isPacked(module)) return module;
  const { code, ...rest } = module;
  const lists = new Map<number, Instr[]>();
  return { ...rest, functions: module.functions.map(({ list, ...fn }) => ({ ...fn, body: code.unpack(list, lists) })) };
}
