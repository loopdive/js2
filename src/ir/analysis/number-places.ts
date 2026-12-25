// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Where the instructions of a program leave numbers for any of its functions: the globals, the number buffers, and the
 * parameters and results of the functions whose callers are all known (#8891, #8963).
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { irGlobalBindingKey } from "../core/global-binding-keys.js";
import type { IrFunction, IrGlobalRef, IrInstr, IrValueId } from "../core/nodes.js";
import { ofCallee } from "./known-callers.js";

export type PlaceKey = string;

/** The functions whose callers are all known. */
export type KnownFunctions = ReadonlyMap<IrUnitId, IrFunction>;

export const parameterPlace = (unitId: IrUnitId, index: number): PlaceKey => `parameter|${unitId}|${index}`;
export const resultPlace = (unitId: IrUnitId): PlaceKey => `result|${unitId}`;

/** Only the program itself reads and writes a global of its source. */
const globalPlace = ({ binding }: IrGlobalRef): PlaceKey | undefined =>
  binding.kind === "source" ? irGlobalBindingKey(binding) : undefined;

/** The place that `instr` reads. */
export function placeReadBy(instr: IrInstr, known: KnownFunctions): PlaceKey | undefined {
  switch (instr.kind) {
    case "global.get":
      return globalPlace(instr.target);
    case "buffer.get":
      return `buffer|${instr.buffer.id}`;
    case "call": {
      const callee = ofCallee(known, instr);
      return callee && resultPlace(callee.unitId);
    }
    default:
      return undefined;
  }
}

export type PlaceWrite = readonly [place: PlaceKey, value: IrValueId];

/** What `instr`, of the function `unitId`, writes to places. */
export function placesWrittenBy(instr: IrInstr, unitId: IrUnitId, known: KnownFunctions): readonly PlaceWrite[] {
  switch (instr.kind) {
    case "global.set": {
      const place = globalPlace(instr.target);
      return place === undefined ? [] : [[place, instr.value]];
    }
    case "buffer.set":
      return [[`buffer|${instr.buffer.id}`, instr.newValue]];
    case "call": {
      const callee = ofCallee(known, instr);
      return callee ? instr.args.map((arg, index) => [parameterPlace(callee.unitId, index), arg]) : [];
    }
    case "early.return":
      return instr.value !== null && known.has(unitId) ? [[resultPlace(unitId), instr.value]] : [];
    default:
      return [];
  }
}

/** What the function returns at the end of its blocks. */
export function placesReturnedTo({ unitId, blocks }: IrFunction, known: KnownFunctions): readonly PlaceWrite[] {
  if (!known.has(unitId)) return [];
  return blocks.flatMap(({ terminator }) =>
    terminator.kind === "return" ? terminator.values.map((value): PlaceWrite => [resultPlace(unitId), value]) : [],
  );
}
