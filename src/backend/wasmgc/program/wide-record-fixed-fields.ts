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
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { seek } from "../../../wasm/physical/code-columns.js";
import { projectionRewriter } from "./closed-projection.js";
import { block } from "./wide-record-access.js";
import { FIXED, setFixed, type WideLayout } from "./wide-record-layout.js";
import type { PlacedAccess, PlacedKey } from "./wide-record-places.js";
import { fixedKeysGlobal } from "./wide-record-shapes.js";

const [OBJECT, VALUE] = [0, 2];
const miss = { op: "br_if", depth: 0 } as const;

/** The access of a literal key with a place, for the key with the fixed slot `fixed`. */
function fixedAccess(
  d: WideLayout,
  { kind, withPlace }: PlacedAccess,
  general: WasmFunction<NeutralInstr>,
  fixed: number,
): WasmFunction<NeutralInstr> {
  // (object, key, place) or (object, key, value, place)
  const arity = kind === "read" ? 3 : 4;
  const load = recordGet(d.record, d.fixedField + fixed);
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
      ? [load, tee(arity), { op: "object.is_null" }, miss, get(arity)]
      : [tee(arity), load, { op: "object.is_null" }, miss, ...setFixed(d, arity, fixed, get(VALUE)), n(1)];
  return {
    name: `__${kind}_fixed_field_${fixed}`,
    typeIdx: general.typeIdx,
    exported: false,
    locals: [
      kind === "read" ? { name: "value", type: { kind: "anyref" } } : { name: "record", type: nullableRef(d.record) },
    ],
    body: [
      block([...guard, ...hit, { op: "return" }]),
      ...Array.from({ length: arity }, (_, i) => get(i)),
      { op: "call", funcIdx: withPlace },
    ],
  };
}

/**
 * The slots of the fixed keys: those that a constructor assigns and then the other ones that the program writes, each with
 * the most accesses first. Their literals must come before the global that lists them.
 */
export function chooseFixedKeys(
  keys: ReadonlyMap<number, PlacedKey>,
  constructed: ReadonlySet<number>,
  list: number,
): ReadonlyMap<number, number> {
  const byAccesses = [...keys]
    .filter(([key, { write }]) => key < list && write)
    .sort(
      ([a, one], [b, other]) =>
        +constructed.has(b) - +constructed.has(a) || other.read + other.write - (one.read + one.write),
    );
  return new Map(byAccesses.slice(0, FIXED).map(([key], slot) => [key, slot]));
}

/** Every access of a fixed key asks its field first. */
export function useFixedFields<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: WideLayout,
  accesses: readonly PlacedAccess[],
  keys: ReadonlyMap<number, PlacedKey>,
  fixed: ReadonlyMap<number, number>,
  list: number,
): M {
  const isCall = directCallMatcher(mod);
  const slots = new Map([...fixed].map(([key, slot]) => [keys.get(key)!.place, slot]));
  const added: WasmFunction<NeutralInstr>[] = [];
  const known = new Map<string, number>();
  const accessOf = (access: PlacedAccess, slot: number): number => {
    const id = `${access.withPlace} ${slot}`;
    const index = known.get(id);
    if (index !== undefined) return index;
    known.set(id, mod.functions.length + added.length);
    added.push(fixedAccess(d, access, mod.functions[access.withPlace]!, slot));
    return mod.functions.length + added.length - 1;
  };
  const calls = seek([], mod, { calls: accesses.map(({ withPlace }) => withPlace) });
  const rewrite = projectionRewriter(calls, (ops, child) =>
    ops.map((op, i) => {
      const place = ops[i - 1];
      const slot = place?.op === "global.get" ? slots.get(place.index) : undefined;
      const access = slot === undefined ? undefined : accesses.find(({ withPlace }) => isCall(op, withPlace));
      return access ? ({ ...op, funcIdx: accessOf(access, slot!) } as NeutralInstr) : rewriteChildren(op, child);
    }),
  );
  const functions = mod.functions.map((fn) => withBody(fn, rewrite(fn.body)));
  const globals = mod.globals.map((global, i) => (i === list ? fixedKeysGlobal(d, [...fixed.keys()]) : global));
  return { ...mod, globals, functions: [...functions, ...added] };
}
