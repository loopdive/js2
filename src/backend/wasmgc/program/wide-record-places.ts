// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9496, #9525, #9685) The rows of a literal key in wide records, where it has no field of its own. Every key remembers the
// two rows it was found in last, and a shape knows the key of each row, so one comparison replaces the search by hash.
// Objects of different constructors share the answer where they hold the key in the same row.
import {
  globalGet,
  i32Const as n,
  i32Local,
  ifEmpty,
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
  miss,
  eqz,
  block,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { atPosition } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import {
  packFunction,
  type CodeEntry,
  type Packed,
  type PackedCode,
  withChangedLists,
} from "../../../wasm/physical/packed-code.js";
import { calleeIn, rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import { literalOperands, literalName, nativeWtf16LiteralData } from "./literal-property-key.js";
import { type KeyRow, setKeyRows } from "./operand-start.js";
import { accessLocals } from "./wide-record-access.js";
import { comparable, hasRow, matchesReference, PLACE, rowOf, SHAPE, type WideLayout } from "./wide-record-layout.js";

/** The record in parameter 0 and its shape. Leaves the block for anything else, also for a record without a shape. */
export const loadWideRecord = (d: WideLayout, owner: number, shape: number): NeutralInstr[] => [
  get(0),
  objectIs(d.record),
  eqz,
  miss,
  get(0),
  objectAs(d.record),
  tee(owner),
  recordGet(d.record, d.shapeField),
  tee(shape),
  { op: "object.is_null" },
  miss,
];

/** Try the last two rows against the current shape. A different receiver
 * may share the row, but the payload always comes from that receiver. */
export function cachedRows(d: WideLayout, place: number, first: number, receiver: { owner: number; shape: number }) {
  const { at: own, locals } = localSlotTable(first, {
    keys: { name: "keys", type: nullableRef(d.values) },
    row: i32Local("row"),
  });
  const rowIn = (field: number): NeutralInstr[] => [get(place), recordGet(d.place, field)];
  const tryPlace = (field: number, hit: readonly NeutralInstr[]): NeutralInstr =>
    block([
      ...rowIn(field),
      tee(own.row),
      get(own.keys),
      { op: "sequence.length" },
      { op: "i32.ge_u" },
      miss,
      get(own.keys),
      get(own.row),
      { op: "sequence.get", type: d.values, inBounds: true },
      comparable,
      ...matchesReference(1),
      eqz,
      miss,
      ...hit,
    ]);
  // childShape adds one key per non-fixed row. Append and fill provide
  // all those values before publishing the shape, and conversion clears
  // the shape. Access the same receiver immediately after matching its key.
  const access = (done: readonly NeutralInstr[], value?: number): NeutralInstr[] => {
    const hit: NeutralInstr[] = [get(receiver.owner), recordGet(d.record, d.valuesField), get(own.row)];
    if (value === undefined) hit.push({ op: "sequence.get", type: d.values, inBounds: true });
    else hit.push(get(value), { op: "sequence.set", type: d.values, inBounds: true });
    hit.push(...done);
    return [
      get(receiver.shape),
      recordGet(d.shape, SHAPE.keys),
      set(own.keys),
      tryPlace(PLACE.last, hit),
      tryPlace(PLACE.before, hit),
    ];
  };
  return { locals, access };
}

/** The code that asks the place in parameter `place` for the row of the key in parameter 1 of the object in parameter 0. */
export function placeAccess(d: WideLayout, place: number) {
  const first = place + 1;
  const { at, locals } = accessLocals(d, first);
  const { at: own, locals: ownLocals } = localSlotTable(first + locals.length, {
    shape: { name: "shape", type: nullableRef(d.shape) },
  });
  return {
    at: { ...at, shape: own.shape },
    locals: [...locals, ...ownLocals],
    /** `access` returns or leaves to `general`. An object that is no record goes to `ordinary` without a second test. */
    body: (access: NeutralInstr[], general: NeutralInstr[], ordinary: NeutralInstr[]): NeutralInstr[] => [
      block([...loadWideRecord(d, at.owner, own.shape), ...access, ...general, { op: "return" }]),
      ...ordinary,
    ],
    remember: [
      ...hasRow(at.slot),
      ifEmpty<NeutralInstr>([
        ...[get(place), get(place), recordGet(d.place, PLACE.last), recordSet(d.place, PLACE.before)],
        ...[get(place), ...rowOf(at.slot), recordSet(d.place, PLACE.last)],
      ]),
    ] satisfies NeutralInstr[],
  };
}

/** A general operation that tests for a wide record, and the same one without this test. */
export interface GeneralAccess {
  readonly index: number;
  readonly ordinary: number;
}

/** A general operation that gets the key's place as its last operand, where the key is a literal. */
export interface PlacedAccess {
  readonly index: number;
  readonly withPlace: number;
  readonly kind: "read" | "write";
  /** Whether the place stands for the operand behind the key. A probe has none: it only comes before a Get. */
  readonly replacesLast: boolean;
  /** The row of the call's key, if its other operands are those that `withPlace` stands for. */
  keyOf(code: PackedCode, setKey: KeyRow): KeyRow;
  /** Whether `withPlace` takes a key with this text. */
  takes(name: string | undefined): boolean;
  /** Only emit a second reader when a literal access actually uses it. */
  readonly variant?: {
    takes(name: string): boolean;
    emit(): WasmFunction<NeutralInstr>;
  };
}

/** What the value of a write shows: a small integer, a float, or the result of an operation on 32 bits. */
type WrittenKind = "small" | "float" | "word";

/** The global of a key's place, and how many accesses the program has. */
export interface PlacedKey {
  readonly place: number;
  read: number;
  write: number;
  readonly name?: string;
  /** The writes whose value is visibly a number. */
  readonly numbers: Record<WrittenKind, number>;
}

/**
 * The representation to expect of a key's values, where that helps its reads. A hint only: even these sites may hand the
 * record to an unknown writer. A slot for any value is better where a number is a rare exception, and for words of 32
 * bits: an integer slot cannot have all of them, and a float would be converted by each read.
 */
export function expectedKind({ read, write, numbers }: PlacedKey): "i32" | "f64" | undefined {
  const { small, float, word } = numbers;
  if (!read || word || !(small + float) || 8 * (small + float) < write) return;
  return float ? "f64" : "i32";
}

/** Resolve each alternate once per module. Fixed fields must see both ordinary and alternate calls. */
function accessTargets<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  accesses: readonly PlacedAccess[],
) {
  const { code } = mod;
  const setKey = setKeyRows(mod);
  const allAccesses = [...accesses];
  const added: WasmFunction<NeutralInstr>[] = [];
  const finders = accesses.map((access) => {
    const { variant } = access;
    let alternate: number | undefined;
    function target(name: string | undefined) {
      if (!access.takes(name)) return undefined;
      if (name === undefined || !variant?.takes(name)) return access.withPlace;
      if (alternate === undefined) {
        alternate = mod.functions.length + added.length;
        added.push(variant.emit());
        allAccesses.push({ ...access, withPlace: alternate });
      }
      return alternate;
    }
    return { ...access, target, keyOf: access.keyOf(code, setKey) };
  });
  return { finders, allAccesses, added };
}

/** Every access of a literal key asks the rows of its last accesses first. `keys` has the literals by their globals. */
export function usePlaces<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  d: WideLayout,
  accesses: readonly PlacedAccess[],
  boxNumber?: number,
): { readonly module: Packed<M>; readonly keys: ReadonlyMap<number, PlacedKey>; readonly allAccesses: PlacedAccess[] } {
  const { code } = mod;
  const calls = rowCallMatcher(mod);
  const { finders, allAccesses, added } = accessTargets(mod, accesses);
  const operands = literalOperands(mod, d.hashedString);
  const globals = [...mod.globals];
  const keys = new Map<number, PlacedKey>();
  const placeOf = (key: number, name: string | undefined): PlacedKey => {
    const known = keys.get(key);
    if (known !== undefined) return known;
    const init: NeutralInstr[] = [
      n(0),
      n(0),
      objectNull(d.shape),
      objectNull(d.shape),
      objectNull(d.shapes),
      // A hint only. The reader always checks the live key and flags, even for an unknown initial hash.
      nativeWtf16LiteralData(mod.globals[key], d.hashedString)?.hash ?? n(0),
      ...(d.countReads ? [{ op: "f64.const", value: 0 } as const] : []),
      { op: "record.new", type: d.place },
    ];
    const place = globals.push({ name: "widePlace", type: nullableRef(d.place), mutable: false, init }) - 1;
    const placed = { place, name, read: 0, write: 0, numbers: { small: 0, float: 0, word: 0 } };
    keys.set(key, placed);
    return placed;
  };
  const own = new Set(accesses.flatMap(({ index, withPlace }) => [index, withPlace]));
  const isSought = code.holding((row) => accesses.some(({ index }) => calls(row, index)));
  const calleeOf = calleeIn(mod);
  const signatures = indexPhysicalTypes(mod.types).entries;
  const writtenKind = (value: number | undefined): WrittenKind | undefined => {
    if (value === undefined) return;
    if (code.is(value, "integer.box")) return "small";
    const callee = calleeOf(value);
    if (callee === undefined) return;
    if (callee === boxNumber) return code.is(value - 1, "f64.convert_i32_s") ? "word" : "float";
    // The box of a word that may be too large for a small integer is a helper of `number-projection.ts`.
    const { params } = signatures[mod.functions[callee]!.typeIdx]!.definition as FuncTypeDef;
    return params.length === 1 && params[0]!.kind === "i32" ? "word" : undefined;
  };
  const functions = mod.functions.map((fn, index) => {
    if (own.has(index) || !isSought(fn.list)) return fn;
    const { key: literalKey, producer } = operands(fn);
    const list = withChangedLists(code, fn.list, isSought, (list, keep) => {
      const [start, end] = [code.start(list), code.end(list)];
      const out: CodeEntry[] = [];
      for (let row = start; row < end; row++) {
        const access = finders.find(({ index }) => calls(row, index));
        const keyRow = access?.keyOf(row, start);
        const key = keyRow === undefined ? undefined : literalKey(keyRow);
        const name = key === undefined ? undefined : literalName(mod.globals[key], d);
        const funcIdx = key === undefined || forcesMiss() ? undefined : access?.target(name);
        if (!access || key === undefined || funcIdx === undefined) {
          out.push(keep(row));
          continue;
        }
        const placed = placeOf(key, name);
        // The Get behind a probe counts for both.
        if (access.replacesLast) placed[access.kind]++;
        if (access.kind === "write") {
          // setKeyRows requires a one-row receiver after the value.
          const kind = writtenKind(producer(row - 2));
          if (kind) placed.numbers[kind]++;
        }
        if (access.replacesLast) out.pop();
        const call: NeutralInstr = { op: "call", funcIdx };
        out.push(globalGet(placed.place), atPosition(call, code.position(row)));
      }
      return out;
    });
    return { ...fn, list };
  });
  for (const fn of added) functions.push(packFunction(code, fn));
  return { module: { ...mod, globals, functions }, keys, allAccesses };
}
