// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9496, #9525) The slots of a literal key in wide records. Every key remembers the two slots it was found in last, and a
// shape knows the key of each slot, so one comparison replaces the search by hash. Objects of different constructors
// share the answer where they hold the key in the same slot.
import {
  globalGet,
  i32Const as n,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  objectNull,
  recordGet,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { atPosition } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { type CodeEntry, type Packed, type PackedCode, withChangedLists } from "../../../wasm/physical/packed-code.js";
import { rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import { literalKeyRows } from "./literal-property-key.js";
import { type KeyRow, setKeyRows } from "./operand-start.js";
import { accessLocals, block } from "./wide-record-access.js";
import { PLACE, SHAPE, type WideLayout } from "./wide-record-layout.js";
import { contains, seek } from "../../../wasm/physical/code-columns.js";

const miss = { op: "br_if", depth: 0 } as const;
const eqz = { op: "i32.eqz" } as const;

/** The code that asks the place in parameter `place` for the slot of the key in parameter 1 of the object in parameter 0. */
export function placeAccess(d: WideLayout, place: number) {
  const first = place + 1;
  const { at, locals } = accessLocals(d, first);
  const { at: own, locals: ownLocals } = localSlotTable(first + locals.length, {
    shape: { name: "shape", type: nullableRef(d.shape) },
    keys: { name: "keys", type: nullableRef(d.keys) },
  });
  const slotIn = (field: number): NeutralInstr[] => [get(place), recordGet(d.place, field)];
  const tryPlace = (field: number, hit: readonly NeutralInstr[]): NeutralInstr =>
    block([
      ...slotIn(field),
      tee(at.slot),
      get(own.keys),
      { op: "sequence.length" },
      { op: "i32.ge_u" },
      miss,
      get(own.keys),
      get(at.slot),
      { op: "sequence.get", type: d.keys },
      get(1),
      { op: "object.same" },
      eqz,
      miss,
      ...hit,
    ]);
  const record: NeutralInstr[] = [
    get(0),
    objectIs(d.record),
    eqz,
    miss,
    get(0),
    objectAs(d.record),
    tee(at.owner),
    recordGet(d.record, d.shapeField),
    tee(own.shape),
    { op: "object.is_null" },
    miss,
  ];
  return {
    at: { ...at, shape: own.shape },
    locals: [...locals, ...ownLocals],
    /** `access` returns or leaves to `general`. An object that is no record goes to `ordinary` without a second test. */
    body: (access: NeutralInstr[], general: NeutralInstr[], ordinary: NeutralInstr[]): NeutralInstr[] => [
      block([...record, ...access, ...general, { op: "return" }]),
      ...ordinary,
    ],
    /** Runs `hit`, which returns, with the slot in `at.slot` if one of the two is the key's. */
    trySlots: (hit: readonly NeutralInstr[]): NeutralInstr[] => [
      get(own.shape),
      recordGet(d.shape, SHAPE.keys),
      set(own.keys),
      tryPlace(PLACE.last, hit),
      tryPlace(PLACE.before, hit),
    ],
    remember: [
      get(place),
      ...slotIn(PLACE.last),
      recordSet(d.place, PLACE.before),
      get(place),
      get(at.slot),
      recordSet(d.place, PLACE.last),
    ] satisfies NeutralInstr[],
  };
}

/** A general operation that tests for a wide record, and the same one without this test. */
export interface GeneralAccess {
  readonly index: number;
  readonly ordinary: number;
}

/** A general operation whose last operand gives way to the place, where the key is a literal. */
export interface PlacedAccess {
  readonly index: number;
  readonly withPlace: number;
  /** The row of the call's key, if its other operands are those that `withPlace` stands for. */
  keyOf(code: PackedCode, setKey: KeyRow): KeyRow;
}

/** Every access of a literal key asks the slots of its last accesses first. */
export function usePlaces<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  d: WideLayout,
  accesses: readonly PlacedAccess[],
): Packed<M> {
  const { code } = mod;
  const calls = rowCallMatcher(mod, code);
  const setKey = setKeyRows(mod);
  const keys = accesses.map((access) => ({ ...access, keyOf: access.keyOf(code, setKey) }));
  const literalKeys = literalKeyRows(mod, d.hashedString);
  const globals = [...mod.globals];
  const places = new Map<number, number>();
  const placeOf = (key: number): number => {
    const known = places.get(key);
    if (known !== undefined) return known;
    const init: NeutralInstr[] = [n(0), n(0), objectNull(d.shape), { op: "record.new", type: d.place }];
    const place = globals.push({ name: "widePlace", type: nullableRef(d.place), mutable: false, init }) - 1;
    places.set(key, place);
    return place;
  };
  const own = new Set(accesses.flatMap(({ index, withPlace }) => [index, withPlace]));
  const isSought = code.holding((row) => accesses.some(({ index }) => calls(row, index)));
  const functions = mod.functions.map((fn, index) => {
    if (own.has(index) || !isSought(fn.list)) return fn;
    const literalKey = literalKeys(fn);
    const list = withChangedLists(code, fn.list, isSought, (list, keep) => {
      const [start, end] = [code.start(list), code.end(list)];
      const out: CodeEntry[] = [];
      for (let row = start; row < end; row++) {
        const access = keys.find(({ index }) => calls(row, index));
        const keyRow = access?.keyOf(row, start);
        const key = keyRow === undefined ? undefined : literalKey(keyRow);
        if (!access || key === undefined || forcesMiss()) {
          out.push(keep(row));
          continue;
        }
        out.pop();
        const call: NeutralInstr = { op: "call", funcIdx: access.withPlace };
        out.push(globalGet(placeOf(key)), atPosition(call, code.position(row)));
      }
      return out;
    });
    return { ...fn, list };
  });
  return { ...mod, globals, functions };
}
