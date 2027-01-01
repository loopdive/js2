// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9685) The literal keys that a program names most have a field of their own in every wide record. An access of one is a
// type test and a load. The field is null where the record lacks the key, holds null or has become an ordinary object: the
// general access knows which.
import {
  i32Const as n,
  localGet as get,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  miss,
  block,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { fieldHit } from "./wide-field-training.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { type Packed, packFunction } from "../../../wasm/physical/packed-code.js";
import { listRewriter, rowsBetween } from "../../../wasm/physical/packed-lists.js";
import { rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import { type FixedReader, readFixedFirst } from "./wide-record-fixed-first.js";
import { FIXED, type WideLayout } from "./wide-record-layout.js";
import type { PlacedAccess, PlacedKey } from "./wide-record-places.js";
import { fixedKeysGlobal } from "./wide-record-shapes.js";
import { projectExpectedFields } from "./wide-record-projections.js";
import { vacantFixed } from "./wide-record-markers.js";
import type { ReceiverCalls } from "./wide-record-receiver-tests.js";
import { getFixed, setFixed } from "./wide-record-values.js";

const [OBJECT, VALUE] = [0, 2];
/** (object, key, place) or (object, key, value, place) */
const ARITY = { read: 3, write: 4 } as const;

const generalAccess = (kind: PlacedAccess["kind"], withPlace: number): NeutralInstr[] => [
  ...Array.from({ length: ARITY[kind] }, (_, i) => get(i)),
  { op: "call", funcIdx: withPlace },
];

/** The access of a literal key with a place, for the key with the fixed slot `fixed`. `missed` runs where it misses. */
function fixedAccess(
  d: WideLayout,
  { kind, withPlace }: PlacedAccess,
  { typeIdx }: { readonly typeIdx: number },
  fixed: number,
  name = `__${kind}_fixed_field_${fixed}`,
  missed = generalAccess(kind, withPlace),
): WasmFunction<NeutralInstr> {
  const arity = ARITY[kind];
  const guard: NeutralInstr[] = [
    get(OBJECT),
    objectIs(d.record),
    { op: "i32.eqz" },
    miss,
    get(OBJECT),
    objectAs(d.record),
  ];
  const hit: NeutralInstr[] =
    kind === "read"
      ? [getFixed(d, fixed), tee(arity), { op: "object.is_null" }, miss, ...fieldHit(d, 2), get(arity)]
      : [tee(arity), ...vacantFixed(d, fixed), miss, ...setFixed(d, arity, fixed, get(VALUE)), n(1)];
  return {
    name,
    typeIdx,
    exported: false,
    locals: [
      kind === "read" ? { name: "value", type: { kind: "anyref" } } : { name: "record", type: nullableRef(d.record) },
    ],
    body: [block([...guard, ...hit, { op: "return" }]), ...missed],
  };
}

/**
 * The slots of the fixed keys: those that a constructor assigns, then the other ones that the program writes, and with
 * `parsed` objects, whose keys come from a text, those that it only reads. Each group has the most accesses first. Their
 * literals must come before the global that lists them.
 */
export function chooseFixedKeys(
  keys: ReadonlyMap<number, PlacedKey>,
  constructed: ReadonlySet<number>,
  list: number,
  names?: readonly string[],
  parsed = false,
): ReadonlyMap<number, number> {
  const preferred = rankedNames(names);
  const byAccesses = [...keys]
    .filter(([key, { write }]) => key < list && (write || parsed))
    .sort(
      ([a, one], [b, other]) =>
        (preferred ? (preferred.get(one.name) ?? FIXED) - (preferred.get(other.name) ?? FIXED) : 0) ||
        +constructed.has(b) - +constructed.has(a) ||
        +!!other.write - +!!one.write ||
        other.read + other.write - (one.read + one.write),
    );
  return new Map(byAccesses.slice(0, FIXED).map(([key], slot) => [key, slot]));
}

/** Ignore malformed profiles. Missing or ineligible keys keep the ordinary
 * ranking, which also fills all slots left over after the preferred ones. */
function rankedNames(names?: readonly string[]) {
  if (!Array.isArray(names) || !names.length || names.length > FIXED) return;
  const ranks = new Map<string | undefined, number>();
  for (const [rank, name] of names.entries()) {
    if (typeof name !== "string" || ranks.has(name)) return;
    ranks.set(name, rank);
  }
  return ranks;
}

/** Every access of a fixed key asks its field first. */
export function useFixedFields<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  d: WideLayout,
  accesses: readonly PlacedAccess[],
  keys: ReadonlyMap<number, PlacedKey>,
  fixed: ReadonlyMap<number, number>,
  list: number,
  tests: ReceiverCalls,
  projection?: number,
): Packed<M> {
  const { code } = mod;
  const calls = rowCallMatcher(mod);
  const slots = new Map([...fixed].map(([key, slot]) => [keys.get(key)!.place, slot]));
  const added: WasmFunction<NeutralInstr>[] = [];
  const known = new Map<string, number>();
  const expectedReads = new Map<number, number>();
  const readers = new Map<number, FixedReader>();
  const accessOf = (access: PlacedAccess, slot: number): number => {
    const id = `${access.withPlace} ${slot}`;
    const index = known.get(id);
    if (index !== undefined) return index;
    const made = mod.functions.length + added.length;
    known.set(id, made);
    const type = mod.functions[access.withPlace]!;
    added.push(fixedAccess(d, access, type, slot));
    if (access.kind === "read") {
      if (d.expected?.has(slot)) expectedReads.set(made, slot);
      const first = () =>
        fixedAccess(d, access, type, slot, `__read_fixed_field_${slot}_first`, [{ op: "object.null" }]);
      readers.set(made, { general: access.withPlace, first });
    }
    return made;
  };
  const accessAt = (row: number) => accesses.find(({ withPlace }) => calls(row, withPlace));
  const rewrite = listRewriter(
    code,
    (row) => accessAt(row) !== undefined,
    (list, child) => {
      const start = code.start(list);
      return rowsBetween(start, code.end(list)).map((row) => {
        const slot = row > start && code.is(row - 1, "global.get") ? slots.get(code.word(row - 1, 0)) : undefined;
        const access = slot === undefined ? undefined : accessAt(row);
        return access ? { of: row, first: accessOf(access, slot!) } : code.withNested(row, child);
      });
    },
  );
  const functions = mod.functions.map((fn) => ({ ...fn, list: rewrite(fn.list) }));
  const globals = mod.globals.map((global, i) => (i === list ? fixedKeysGlobal(d, [...fixed.keys()]) : global));
  const result = { ...mod, globals, functions: [...functions, ...added.map((fn) => packFunction(code, fn))] };
  // A projected numeric read would skip the observation in the fixed reader.
  const projected =
    !d.countReads && projection !== undefined && expectedReads.size
      ? { ...result, functions: projectExpectedFields(result, d, expectedReads, projection) }
      : result;
  return readFixedFirst(projected, readers, tests);
}
