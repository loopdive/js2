// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Where the instructions of a program leave numbers for any of its functions: the globals, the number buffers, and the
 * parameters and results of the functions whose callers are all known (#8891, #8963).
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { irSourceGlobalBindingKey } from "../core/binding-key-primitives.js";
import { irGlobalBindingKey } from "../core/global-binding-keys.js";
import { irModuleGlobalBindingId, parseIrModuleGlobalBindingId } from "../core/module-binding-ids.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import type { IrFunction, IrGlobalRef, IrInstr, IrValueId } from "../core/nodes.js";
import { ofCallee } from "./known-callers.js";

export type PlaceKey = string;

/** The functions whose callers are all known. */
export type KnownFunctions = ReadonlyMap<IrUnitId, IrFunction>;

export const parameterPlace = (unitId: IrUnitId, index: number): PlaceKey => `parameter|${unitId}|${index}`;
export const resultPlace = (unitId: IrUnitId): PlaceKey => `result|${unitId}`;

/** Only the program itself reads and writes a global of its source, unless it exports it (`placesOfHost`). */
const globalPlace = ({ binding }: IrGlobalRef): PlaceKey | undefined =>
  binding.kind === "source" ? irGlobalBindingKey(binding) : undefined;

/** The globals among `exported`, which the host reads and writes as well. */
export function placesOfHost(functions: readonly IrFunction[], exported: ReadonlySet<string>): ReadonlySet<PlaceKey> {
  const places = new Set<PlaceKey>();
  for (const fn of functions)
    forEachBodyInstruction(fn, (instr) => {
      const isGlobal = instr.kind === "global.get" || instr.kind === "global.set";
      const place = isGlobal && exported.has(instr.target.binding.bindingId) && globalPlace(instr.target);
      if (place) places.add(place);
    });
  return places;
}

/**
 * The globals whose binding throws for a read in front of its first write, as those of `let` and `const` do. The write
 * sets a flag for that, so nobody sees what the global holds at the start (#9305).
 */
export function globalsReadOnceWritten(functions: readonly IrFunction[]): ReadonlySet<PlaceKey> {
  const places = new Set<PlaceKey>();
  const addFlagged = (instr: IrInstr): void => {
    const flag = instr.kind === "global.set" ? parseIrModuleGlobalBindingId(instr.target.binding.bindingId) : undefined;
    if (flag?.role !== "module-tdz") return;
    places.add(irSourceGlobalBindingKey(irModuleGlobalBindingId(flag.sourceId, flag.declarationOrdinal)));
  };
  for (const fn of functions) forEachBodyInstruction(fn, addFlagged);
  return places;
}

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
