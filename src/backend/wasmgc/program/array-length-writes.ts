// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9718) `array.length = n` where the array has that length already: a program that may have added elements since it
// noted the length writes it back without a look, and Array.prototype's methods write the length that their elements gave
// the array. Nothing changes then, and the general Set would search the table for it.
import {
  ifEmpty,
  i32Const as n,
  localGet as get,
  objectAs,
  objectIs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import type { GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { type Packed, packFunction, withChangedLists } from "../../../wasm/physical/packed-code.js";
import { rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import type { ArrayReadSlots } from "../resources/native-realm-arrays.js";
import { literalKeyRows, literalName } from "./literal-property-key.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { sameObject } from "./receiver-paths.js";

/** Sends each Set of `length` through {@link lengthWriter}. */
export function keepUnchangedLengths<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  s: NativeReceiverSlots | undefined,
): Packed<M> {
  const set = s?.arrays?.set;
  if (set === undefined || forcesMiss()) return mod;
  const { code } = mod;
  const calls = rowCallMatcher(mod);
  const literalKeys = literalKeyRows(mod, s!.hashedString);
  const writer = mod.functions.length;
  let used = false;
  const isSet = code.holding((row) => calls(row, set));
  const functions = mod.functions.map((fn) => {
    if (!isSet(fn.list)) return fn;
    const literalKey = literalKeys(fn);
    const list = withChangedLists(code, fn.list, isSet, (list, keep) => {
      const start = code.start(list);
      return code.rowsOf(list).map((row) => {
        // The operands are the object, the key, the value and the receiver, which is the object again.
        const same = row - 4 >= start && calls(row, set) && code.sameLocal(row - 4, row - 1);
        const key = same ? literalKey(row - 3) : undefined;
        if (key === undefined || literalName((mod.globals as GlobalDef<NeutralInstr>[])[key], s!) !== "length")
          return keep(row);
        used = true;
        return { ...(code.instruction(row) as Extract<NeutralInstr, { op: "call" }>), funcIdx: writer };
      });
    });
    return { ...fn, list };
  });
  if (!used) return mod;
  const added = packFunction(code, lengthWriter(s!, s!.arrays!, mod.functions[set]!.typeIdx, set));
  return { ...mod, functions: [...functions, added] };
}

/** (object, "length", value, object) -> done: the general Set but for an array whose `length` is writable and this value. */
function lengthWriter(
  { propEntry }: NativeReceiverSlots,
  { type, lengthEntry }: ArrayReadSlots,
  typeIdx: number,
  set: number,
): WasmFunction<NeutralInstr> {
  const entry: NeutralInstr[] = [get(0), objectAs(type), recordGet(type, lengthEntry)];
  const [held, given] = [4, 2];
  return {
    name: "__write_array_length",
    typeIdx,
    exported: false,
    locals: [{ name: "held", type: { kind: "anyref" } }],
    body: [
      get(0),
      objectIs(type),
      ifEmpty([
        ...[...entry, recordGet(propEntry, PROP_ENTRY_FIELD.value), { op: "local.set", index: held } as const],
        ...sameObject(get(given), get(held)),
        ...[...entry, recordGet(propEntry, PROP_ENTRY_FIELD.flags), n(flags.writable), { op: "i32.and" } as const],
        ...[n(0), { op: "i32.ne" } as const, { op: "i32.and" } as const],
        ifEmpty([n(1), { op: "return" }]),
      ]),
      ...[get(0), get(1), get(given), get(3), { op: "call", funcIdx: set } as const],
    ],
  };
}
