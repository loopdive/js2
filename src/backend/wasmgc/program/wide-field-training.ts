// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Train the ranking of wide fields on hits, never on a failed lookup or on
// the number of times a prototype getter happens to run.
import {
  globalGet,
  ifEmpty,
  localTee as tee,
  localGet as get,
  objectAs,
  recordGet,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { packFunction, type Packed } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { PLACE, type WideLayout } from "./wide-record-layout.js";
import type { PlacedKey } from "./wide-record-places.js";
import { fixedKeysGlobal } from "./wide-record-shapes.js";
import { fieldCounterPrefix as prefix, fieldCountChunk as chunk } from "./wide-field-profile.js";

export const fieldHit = (d: WideLayout, place: number): NeutralInstr[] =>
  d.countReads
    ? [
        get(place),
        get(place),
        recordGet(d.place, PLACE.hits),
        { op: "f64.const", value: 1 },
        { op: "f64.add" },
        recordSet(d.place, PLACE.hits),
      ]
    : [];

/** On a successful own read only the result is still live. Count it if a
 * fixed field could return it. Null would require the ordinary lookup. */
export const trainOwnRead = (d: WideLayout, place: number, result: number): NeutralInstr[] =>
  d.countReads
    ? [tee(result), { op: "object.is_null" }, ifEmpty<NeutralInstr>([], fieldHit(d, place)), get(result)]
    : [];

/** One reader per bounded array, regardless of how many sites name a key.
 * Encode the names in the training export so the host needs no heap layout. */
export function exportFieldCounts<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  d: WideLayout,
  keys: ReadonlyMap<number, PlacedKey>,
  list: number,
): Packed<M> {
  const candidates = [...keys].filter(([key, p]) => key < list && p.read && p.write && p.name !== undefined);
  if (!candidates.length) return mod;
  if (mod.exports.some((e) => e.name.startsWith(prefix))) throw new Error("Wide-field training export collision");
  const functions = [...mod.functions];
  const globals = [...mod.globals];
  const exports = [...mod.exports];
  const typeIdx = indexPhysicalTypes(mod.types).entries.length;
  for (let start = 0; start < candidates.length; start += chunk) {
    const group = candidates.slice(start, start + chunk);
    const name = prefix + JSON.stringify([start, ...group.map(([, p]) => p.name)]);
    const table =
      globals.push({
        ...fixedKeysGlobal(
          d,
          group.map(([, p]) => p.place),
        ),
        name: "wideCounters",
      }) - 1;
    exports.push({ name, desc: { kind: "func", index: functions.length } });
    functions.push(
      packFunction(mod.code, {
        name: "wideFieldHits",
        typeIdx,
        exported: true,
        locals: [],
        body: [
          globalGet(table),
          get(0),
          { op: "sequence.get", type: d.values },
          objectAs(d.place),
          recordGet(d.place, PLACE.hits),
        ],
      }),
    );
  }
  return {
    ...mod,
    functions,
    globals,
    exports,
    types: [...mod.types, { kind: "func", params: [{ kind: "i32" }], results: [{ kind: "f64" }] }],
  };
}
