// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { WasmModule } from "../ir/types.js";
import type { LoweredInstr } from "../wasm/model/neutral-instructions.js";
import { type Packed, packModule, unpackModule } from "../wasm/physical/packed-code.js";
import { unpackWhenRead } from "../wasm/physical/stored-bodies.js";

export type PackedModule = Packed<WasmModule<LoweredInstr>>;
/** (#10007) What can be written as a binary or as text: a module with instruction objects, or with columns. */
export type FinishedModule = WasmModule<LoweredInstr> | PackedModule;

const isPacked = (module: FinishedModule): module is PackedModule => "code" in module;

/** `keepsPositions`: whether a source map is wanted. */
export const packed = (module: FinishedModule, keepsPositions: boolean): PackedModule =>
  isPacked(module) ? module : packModule(module, keepsPositions);

export const unpacked = (module: FinishedModule): WasmModule<LoweredInstr> =>
  isPacked(module) ? unpackModule<WasmModule<LoweredInstr>>(module) : module;
/** The same for steps that leave most bodies as they are ({@link unpackWhenRead}). */
export const unpackedWhenRead = (module: FinishedModule): WasmModule<LoweredInstr> =>
  isPacked(module) ? unpackWhenRead<WasmModule<LoweredInstr>>(module) : module;
