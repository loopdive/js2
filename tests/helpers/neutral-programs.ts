// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) Hand-written neutral programs that run on both backends.
import { isDeepStrictEqual } from "node:util";
import { lowerToLinearMemory } from "../../src/backend/linear/module-lowering.js";
import { widenNonDefaultableTypes } from "../../src/compiler/output.js";
import { emitBinary } from "../../src/emit/binary.js";
import { unpacked } from "../../src/emit/finished-module.js";
import { createEmptyModule } from "../../src/ir/types.js";
import { walkInstructionDag } from "../../src/wasm/model/instruction-walk.js";
import type { ValType } from "../../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../../src/wasm/model/neutral-instructions.js";
import type { RecordRole } from "../../src/wasm/model/record-roles.js";
import { forgetCode } from "../../src/wasm/physical/code-columns.js";
import { neutralProgram } from "../../src/wasm/physical/neutral-program.js";
import { gcProgram } from "../../src/wasm/physical/neutral-to-gc.js";
import { type Packed, unpackModule } from "../../src/wasm/physical/packed-code.js";
import { toGcModule } from "../../src/wasm/physical/packed-gc-form.js";
import { type ModuleStart, USUAL_START } from "../../src/wasm/physical/started-module.js";
import { PhysicalModuleReservations } from "../../src/wasm/physical/module-reservations.js";
import { inColumns, inGcForm } from "./gc-module.js";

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

/** An empty module whose bodies a test writes itself, as a program pass takes it. */
export const neutralModule = () => neutralProgram(createEmptyModule());
export type NeutralModule = ReturnType<typeof neutralModule>;
/** `mod` for a pass after a test edited its bodies in place: a pass may remember what it learnt of a body (#9807). */
export function withNewBodies(mod: NeutralModule): NeutralModule {
  forgetCode();
  return { ...mod, functions: mod.functions.map((fn) => ({ ...fn, body: [...fn.body] })) };
}
type ColumnStep = (mod: Packed<NeutralModule>) => Packed<NeutralModule>;
/** `mod` after a pass over code in columns. */
export const onColumns = (pass: ColumnStep, mod: NeutralModule): NeutralModule => unpackModule(pass(inColumns(mod)));
/** Whether the pass answers the module that it gets, with the same code. */
export function declines(pass: ColumnStep, mod: NeutralModule): boolean {
  const packed = inColumns(mod);
  const before = unpackModule<NeutralModule>(packed);
  return pass(packed) === packed && isDeepStrictEqual(unpackModule(packed), before);
}
export const emitGc = (program: NeutralModule): Uint8Array => emitBinary(toGcModule(inColumns(program)));

/** Runs the start of a program while it is compiled. */
export const RUNS_NOW: ModuleStart = {
  ...USUAL_START,
  run(module) {
    const binary = emitBinary({ ...createEmptyModule(), ...module });
    try {
      return { exports: instantiate(binary) as unknown as WebAssembly.Exports, size: binary.length };
    } catch {
      return undefined;
    }
  },
};

/** Leaves the start of a program to its run time. */
export const RUNS_LATER: ModuleStart = { ...USUAL_START, run: () => undefined };

/** `program` as linear memory has it, with what the whole program shows (#9617). */
export const inLinearMemory = (program: NeutralModule, start = RUNS_LATER) =>
  gcProgram(unpacked(lowerToLinearMemory(program, { start, keepsPositions: true })));

/** The module a backend makes of the program `build` writes into a ledger. */
export function lower(backend: Backend, build: (tx: PhysicalModuleReservations) => void) {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module, "neutral");
  build(tx);
  tx.seal();
  widenNonDefaultableTypes(module);
  const program = neutralProgram(module);
  return backend === "linear" ? inLinearMemory(program) : inGcForm(program);
}
/** The exports of the same module. */
export function run(backend: Backend, build: (tx: PhysicalModuleReservations) => void): Exports {
  const lowered = lower(backend, build);
  if (backend === "linear") lowered.exports.push({ name: "memory", desc: { kind: "memory", index: 0 } });
  return instantiate(emitBinary(lowered));
}
/** A record type with mutable fields of the `types`. */
export const reserveRecord = (
  tx: PhysicalModuleReservations,
  name: string,
  types: readonly ValType[],
  superTypeIdx = -1,
  role?: RecordRole,
): number =>
  tx.reserveType(name, {
    kind: "struct",
    name,
    superTypeIdx,
    ...(role && { role }),
    fields: types.map((type, index) => ({ name: `f${index}`, type, mutable: true })),
  }).typeIndex;

/** Reserve a function `[i32] -> [i32]` for each body. The answer exports and fills them, once `tx` is frozen. */
export function reserveBodies(
  tx: PhysicalModuleReservations,
  bodies: Readonly<Record<string, NeutralInstr[]>>,
  locals: readonly ValType[] = [],
): () => void {
  const functions = Object.entries(bodies).map(([name, body]) => ({
    name,
    body,
    fn: tx.reserveFunction(`fn:${name}`, name, { params: [I32], results: [I32] }),
  }));
  return () => {
    for (const { name, body, fn } of functions) {
      tx.defineExport(`export:${name}`, name, fn);
      tx.fillFunction(fn, { locals: locals.map((type, index) => ({ name: `l${index}`, type })), body });
    }
  };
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

/** The rows of the instructions of `mod` in `packed`, which holds the same code. */
export function rowsOf(mod: NeutralModule, packed: Packed<NeutralModule>): Map<NeutralInstr, number> {
  const rows = new Map<NeutralInstr, number>();
  for (const [index, { body }] of mod.functions.entries()) {
    const ops: NeutralInstr[] = [];
    walkInstructionDag(body, (op) => void ops.push(op));
    packed.code.walk(packed.functions[index]!.list, (row) => void rows.set(ops.shift()!, row));
  }
  return rows;
}
