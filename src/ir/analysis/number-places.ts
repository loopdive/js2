// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Where the instructions of a program leave numbers for any of its functions: the globals, the number buffers, and the
 * parameters and results of the functions whose callers are all known (#8891, #8963).
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { irSourceGlobalBindingKey } from "../core/binding-key-primitives.js";
import { irGlobalBindingKey } from "../core/global-binding-keys.js";
import { irModuleGlobalBindingId, parseIrModuleGlobalBindingId } from "../core/module-binding-ids.js";
import { asVal } from "../core/types.js";
import type { IrNumberBuffer } from "../core/number-buffers.js";
import type { IrFunction, IrGlobalRef, IrInstr, IrValueId } from "../core/nodes.js";
import { functionsWithKnownCallers, ofCallee } from "./known-callers.js";

export type PlaceKey = string;

/** The functions whose callers are all known. */
export type KnownFunctions = ReadonlyMap<IrUnitId, Pick<IrFunction, "unitId">>;

export const parameterPlace = (unitId: IrUnitId, index: number): PlaceKey => `parameter|${unitId}|${index}`;
export const resultPlace = (unitId: IrUnitId): PlaceKey => `result|${unitId}`;

/** Only the program itself reads and writes a global of its source, unless it exports it (`ofHost`). */
const globalPlace = ({ binding }: IrGlobalRef): PlaceKey | undefined =>
  binding.kind === "source" ? irGlobalBindingKey(binding) : undefined;

/** Collect storage alongside call targets. A later write can still mark a global
 * as exported or guarded by a temporal dead zone, so decide its initial range only
 * after seeing every function. Keep the first read of each buffer. */
export function numberPlaces(functions: readonly IrFunction[], exported: ReadonlySet<string>) {
  const ofHost = new Set<PlaceKey>();
  const startsUnseen = new Set<PlaceKey>();
  const storage = new Map<PlaceKey, IrNumberBuffer | undefined>();
  const known = functionsWithKnownCallers(functions, (instr) => {
    if (instr.kind === "buffer.get") {
      const key = bufferPlace(instr.buffer);
      if (!storage.has(key)) storage.set(key, instr.buffer);
      return;
    }
    if (instr.kind !== "global.get" && instr.kind !== "global.set") return;
    const id = instr.target.binding.bindingId;
    const key = globalPlace(instr.target);
    if (key && exported.has(id)) ofHost.add(key);
    if (instr.kind === "global.set") {
      const flag = parseIrModuleGlobalBindingId(id);
      if (flag?.role === "module-tdz")
        startsUnseen.add(irSourceGlobalBindingKey(irModuleGlobalBindingId(flag.sourceId, flag.declarationOrdinal)));
    } else if (key !== undefined && instr.resultType) {
      const kind = asVal(instr.resultType)?.kind;
      if (kind === "f64" || kind === "i32") storage.set(key, undefined);
    }
  });
  return { known, ofHost, startsUnseen, storage };
}

const bufferPlace = (buffer: IrNumberBuffer) => `buffer|${buffer.id}`;

/** The place that `instr` reads. */
export function placeReadBy(instr: IrInstr, known: KnownFunctions): PlaceKey | undefined {
  switch (instr.kind) {
    case "global.get":
      return globalPlace(instr.target);
    case "buffer.get":
      return bufferPlace(instr.buffer);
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
      return [[bufferPlace(instr.buffer), instr.newValue]];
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
