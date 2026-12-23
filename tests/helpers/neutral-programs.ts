// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) Hand-written neutral programs that run on both backends.
import { lowerToLinearMemory } from "../../src/backend/linear/module-lowering.js";
import { widenNonDefaultableTypes } from "../../src/compiler/output.js";
import { emitBinary } from "../../src/emit/binary.js";
import { createEmptyModule, type WasmModule } from "../../src/ir/types.js";
import type { ValType } from "../../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../../src/wasm/model/neutral-instructions.js";
import { PhysicalModuleReservations } from "../../src/wasm/physical/module-reservations.js";

export const BACKENDS = ["wasmgc", "linear"] as const;
export type Backend = (typeof BACKENDS)[number];
export type Exports = Record<string, (...args: number[]) => number | bigint>;
export const I32: ValType = { kind: "i32" };
export const EMPTY = { kind: "empty" } as const;

export const instantiate = (binary: Uint8Array): Exports =>
  new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource)).exports as Exports;

export const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
export const constant = (value: number): NeutralInstr => ({ op: "i32.const", value });
export const INPUT: NeutralInstr = { op: "local.get", index: 0 };

/** The exports of the program `build` writes into a ledger, for the backend that lowers it. */
export function run(backend: Backend, build: (tx: PhysicalModuleReservations, module: WasmModule) => void): Exports {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module, backend === "linear" ? "neutral" : "gc");
  build(tx, module);
  tx.seal();
  if (backend === "wasmgc") widenNonDefaultableTypes(module);
  const lowered = backend === "linear" ? lowerToLinearMemory(module) : module;
  if (backend === "linear") lowered.exports.push({ name: "memory", desc: { kind: "memory", index: 0 } });
  return instantiate(emitBinary(lowered));
}
/** What a call answers, or that it traps. */
export function outcome(call: () => number | bigint): number | bigint | "trap" {
  try {
    return call();
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) return "trap";
    throw error;
  }
}
