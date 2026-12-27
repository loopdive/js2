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
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import { atPosition, SOURCE_POS } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { projectionRewriter } from "./closed-projection.js";
import { literalName } from "./literal-property-key.js";
import { type SetSites, setKeys } from "./operand-start.js";
import { literalKeyOperands } from "./receiver-helper-sites.js";
import { accessLocals } from "./wide-record-access.js";
import { PLACE, SHAPE, type WideLayout, hasRow, rowOf } from "./wide-record-layout.js";
import { contains, seek } from "../../../wasm/physical/code-columns.js";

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

/** The code that asks the place in parameter `place` for the row of the key in parameter 1 of the object in parameter 0. */
export function placeAccess(d: WideLayout, place: number) {
  const first = place + 1;
  const { at, locals } = accessLocals(d, first);
  const { at: own, locals: ownLocals } = localSlotTable(first + locals.length, {
    shape: { name: "shape", type: nullableRef(d.shape) },
    keys: { name: "keys", type: nullableRef(d.keys) },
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
      { op: "sequence.get", type: d.keys },
      get(1),
      { op: "object.same" },
      eqz,
      miss,
      ...hit,
    ]);
  return {
    at: { ...at, shape: own.shape, row: own.row },
    locals: [...locals, ...ownLocals],
    /** `access` returns or leaves to `general`. An object that is no record goes to `ordinary` without a second test. */
    body: (access: NeutralInstr[], general: NeutralInstr[], ordinary: NeutralInstr[]): NeutralInstr[] => [
      block([...loadWideRecord(d, at.owner, own.shape), ...access, ...general, { op: "return" }]),
      ...ordinary,
    ],
    /** Runs `hit`, which returns, with the row in `at.row` if one of the two is the key's. */
    tryRows: (hit: readonly NeutralInstr[]): NeutralInstr[] => [
      get(own.shape),
      recordGet(d.shape, SHAPE.keys),
      set(own.keys),
      tryPlace(PLACE.last, hit),
      tryPlace(PLACE.before, hit),
    ],
    remember: [
      ...hasRow(at.slot),
      ifEmpty<NeutralInstr>([
        ...[get(place), ...rowIn(PLACE.last), recordSet(d.place, PLACE.before)],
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

/** A general operation whose last operand gives way to the place, where the key is a literal. */
export interface PlacedAccess {
  readonly index: number;
  readonly withPlace: number;
  readonly kind: "read" | "write";
  /** The key of the call at `i`, if its other operands are those that `withPlace` stands for. */
  keyOf(ops: readonly NeutralInstr[], i: number, sites: SetSites): NeutralInstr | undefined;
  /** Whether `withPlace` takes a key with this text. */
  takes(name: string | undefined): boolean;
}

/** The global of a key's place, and how many accesses the program has. */
export interface PlacedKey {
  readonly place: number;
  read: number;
  write: number;
}

/** Every access of a literal key asks the rows of its last accesses first. `keys` has the literals by their globals. */
export function usePlaces<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: WideLayout,
  accesses: readonly PlacedAccess[],
): { readonly module: M; readonly keys: ReadonlyMap<number, PlacedKey> } {
  const isCall = directCallMatcher(mod);
  const setSites = setKeys(mod);
  const literalKeys = literalKeyOperands(mod, d.hashedString);
  const globals = [...mod.globals];
  const keys = new Map<number, PlacedKey>();
  const placeOf = (key: number): PlacedKey => {
    const known = keys.get(key);
    if (known !== undefined) return known;
    const init: NeutralInstr[] = [
      n(0),
      n(0),
      objectNull(d.shape),
      objectNull(d.shape),
      objectNull(COMPARABLE_OBJECT),
      objectNull(d.propEntry),
      { op: "record.new", type: d.place },
    ];
    const place = globals.push({ name: "widePlace", type: nullableRef(d.place), mutable: false, init }) - 1;
    const placed = { place, read: 0, write: 0 };
    keys.set(key, placed);
    return placed;
  };
  const own = new Set(accesses.flatMap(({ index, withPlace }) => [index, withPlace]));
  const calls = seek([], mod, { calls: accesses.map(({ index }) => index) });
  const functions = mod.functions.map((fn, index) => {
    if (own.has(index) || !contains(fn.body, calls)) return fn;
    const literalKey = literalKeys(fn);
    const rewrite = projectionRewriter(calls, (ops, child) => {
      const out: NeutralInstr[] = [];
      for (const [i, op] of ops.entries()) {
        const access = accesses.find((candidate) => isCall(op, candidate.index));
        const key = access && literalKey(access.keyOf(ops, i, setSites));
        if (access && key !== undefined && access.takes(literalName(mod.globals[key], d)) && !forcesMiss()) {
          const placed = placeOf(key);
          placed[access.kind]++;
          const call = atPosition<NeutralInstr>({ op: "call", funcIdx: access.withPlace }, op[SOURCE_POS]);
          out.splice(-1, 1, globalGet(placed.place), call);
        } else out.push(rewriteChildren(op, child));
      }
      return out;
    });
    return withBody(fn, rewrite(fn.body));
  });
  return { module: { ...mod, globals, functions }, keys };
}
