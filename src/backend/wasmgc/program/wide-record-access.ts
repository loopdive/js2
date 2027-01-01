// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9448) Get, Set and [[DefineOwnProperty]] of a wide record, in front of the general operations. An access that is
// out of the ordinary goes on there, where the first read of the property table makes the record an ordinary object.
import {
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
  block,
  miss,
  eqz,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { ANY_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { guardLiveRecord } from "./record-table-reads.js";
import { comparable, hashOf, matchesReference, SHAPE, shapeOf, type WideLayout } from "./wide-record-layout.js";
import { loadWideValue, storeWideValue } from "./wide-record-values.js";
import { UNCERTAIN } from "./wide-record-shapes.js";

const ret = { op: "return" } as const;
const isNull = { op: "object.is_null" } as const;
const call = (funcIdx: number) => ({ op: "call", funcIdx }) as const;

/** The functions of the shapes that an access calls. */
export interface WideCalls {
  readonly slot: number;
  readonly step: number;
  readonly appends: number;
  readonly append: number;
}

/**
 * Get asks the prototype with the original receiver (§10.1.8.1). Set needs a proven own assignment
 * (§10.1.9.2). A probe may answer null for "not read here". A define asks nobody.
 */
export type WideAccess =
  | { readonly kind: "get"; readonly get: number; readonly receiver: number }
  | { readonly kind: "probe" }
  | { readonly kind: "ownWrite" }
  | { readonly kind: "set" }
  | { readonly kind: "define" }
  | { readonly kind: "parsed" };

/** The parameters of every operation start with the object and the key. The value and the last operand follow. */
const [OBJECT, KEY, VALUE, LAST] = [0, 1, 2, 3];

/** The locals of an access: the record, the key hash, the place of its value, the next shape. */
export function accessLocals(d: WideLayout, first: number) {
  return localSlotTable(first, {
    owner: { name: "wide", type: nullableRef(d.record) },
    hash: i32Local("wideHash"),
    slot: i32Local("wideSlot"),
    next: { name: "wideNext", type: nullableRef(d.shape) },
  });
}
type Locals = ReturnType<typeof accessLocals>["at"];

/** Leaves with `hit` for a key of the record. A hash collision leaves `uncertain` blocks. */
const findSlot = (
  d: WideLayout,
  at: Locals,
  calls: Pick<WideCalls, "slot">,
  hit: NeutralInstr[],
  uncertain: number,
): NeutralInstr[] => [
  ...shapeOf(d, at.owner),
  get(KEY),
  get(at.hash),
  call(calls.slot),
  tee(at.slot),
  n(0),
  { op: "i32.ge_s" },
  ifEmpty<NeutralInstr>([...hit, ret]),
  get(at.slot),
  n(UNCERTAIN),
  { op: "i32.eq" },
  { op: "br_if", depth: uncertain },
];

/** A literal read remembers an own slot and can probe a table on a proven miss. */
export function readBody(
  d: WideLayout,
  at: Locals,
  calls: Pick<WideCalls, "slot">,
  access: Extract<WideAccess, { kind: "get" | "probe" }>,
  literal?: {
    readonly found: readonly NeutralInstr[];
    readonly loaded: readonly NeutralInstr[];
    /** Looks into the table of the prototype before the general Get does. */
    readonly inherited?: { readonly parent: number; readonly probe: NeutralInstr };
    /** Runs with the answer of the general Get on the stack, and leaves it there. */
    readonly answered?: readonly NeutralInstr[];
  },
): NeutralInstr[] {
  const proto: NeutralInstr[] = [get(at.owner), recordGet(d.object, O.proto)];
  const table = literal?.inherited;
  const inherited = table
    ? [tee(table.parent), isNull, miss, table.probe, get(table.parent)]
    : [isNull, miss, ...proto];
  return [
    ...findSlot(
      d,
      at,
      calls,
      [...(literal?.found ?? []), ...loadWideValue(d, at.owner, at.slot), ...(literal?.loaded ?? [])],
      0,
    ),
    ...(access.kind === "probe"
      ? [objectNull(ANY_OBJECT)]
      : [...proto, ...inherited, get(KEY), get(access.receiver), call(access.get), ...(literal?.answered ?? [])]),
    ret,
  ];
}

/** `found` runs before the value of an own key is written, `appended` before the record gets the key. */
export function writeBody(
  d: WideLayout,
  at: Locals,
  calls: WideCalls,
  access: Extract<WideAccess, { kind: "set" | "define" | "parsed" }>,
  { found, appended }: Record<"found" | "appended", readonly NeutralInstr[]> = { found: [], appended: [] },
): NeutralInstr[] {
  const answer = access.kind === "set" ? [n(1)] : [];
  // The last shape that followed this one is the likely one. Its key proves that the record lacks it.
  const findNext = block([
    ...shapeOf(d, at.owner),
    recordGet(d.shape, SHAPE.last),
    tee(at.next),
    isNull,
    ifEmpty<NeutralInstr>(
      [],
      [get(at.next), recordGet(d.shape, SHAPE.key), ...matchesReference(KEY), { op: "br_if", depth: 1 }],
    ),
    ...findSlot(d, at, calls, [...found, ...storeWideValue(d, at.owner, at.slot, VALUE), ...answer], 1),
    ...shapeOf(d, at.owner),
    get(KEY),
    get(at.hash),
    call(calls.step),
    tee(at.next),
    isNull,
    { op: "br_if", depth: 1 },
  ]);
  return [
    findNext,
    // On a miss let the original Set walk from the record. Starting at a TypedArray
    // prototype would turn an inherited index into a write to the array itself.
    ...(access.kind === "set"
      ? [get(at.owner), get(at.next), get(KEY), get(at.hash), call(calls.appends), eqz, miss]
      : []),
    ...appended,
    get(at.owner),
    get(at.next),
    get(VALUE),
    call(calls.append),
    ...answer,
    ret,
  ];
}

/** Set writes to its receiver, which must be the record. A define names the attributes that every value here has. */
const LAST_OPERAND = {
  get: () => [],
  probe: () => [],
  ownWrite: () => [],
  set: (d) => [get(LAST), objectIs(d.record), eqz, miss, get(LAST), comparable, ...matchesReference(OBJECT), eqz, miss],
  define: () => [get(LAST), { op: "f64.const", value: FULL_DATA_DESCRIPTOR }, { op: "f64.ne" }, miss],
  // The parser defines plain data only.
  parsed: () => [],
} satisfies Record<WideAccess["kind"], (d: WideLayout) => NeutralInstr[]>;

/** Literal accesses only take hashed strings. A computed symbol keeps its identity and uses the ordinary table's hash. */
export function hashedKey(d: WideLayout, at: Locals, symbol?: WideLayout["symbolKey"]): NeutralInstr[] {
  const string: NeutralInstr[] = [get(KEY), objectAs(d.hashedString), hashOf(d), tee(at.hash), eqz];
  if (!symbol) return [get(KEY), objectIs(d.hashedString), eqz, miss, ...string, miss];
  const leave = { op: "br_if", depth: 1 } as const;
  return [
    get(KEY),
    objectIs(d.hashedString),
    ifEmpty<NeutralInstr>(
      [...string, leave],
      [get(KEY), objectIs(symbol.type), eqz, leave, get(KEY), call(symbol.hash), set(at.hash)],
    ),
  ];
}

/** The access in one block in front of `fn`: leaving the block takes the general operation. */
export function wideAccess(
  fn: WasmFunction<NeutralInstr>,
  arity: number,
  d: WideLayout,
  calls: WideCalls,
  access: WideAccess,
): WasmFunction<NeutralInstr> {
  const { at, locals } = accessLocals(d, arity + fn.locals.length);
  const body =
    access.kind === "get" || access.kind === "probe"
      ? readBody(d, at, calls, access)
      : access.kind === "ownWrite"
        ? // An exact live own slot is writable data and shadows even a missing builtin.
          // A miss must never
          // append or call an inherited setter in this conditional operation.
          findSlot(d, at, calls, [...storeWideValue(d, at.owner, at.slot, VALUE), n(1)], 0)
        : writeBody(d, at, calls, access);
  return {
    ...fn,
    locals: [...fn.locals, ...locals],
    body: [
      block([
        ...guardLiveRecord(d, OBJECT, at.owner),
        ...LAST_OPERAND[access.kind](d),
        ...hashedKey(d, at, d.symbolKey),
        ...body,
      ]),
      ...fn.body,
    ],
  };
}
