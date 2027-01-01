// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What every kind of record needs around the code that knows only the ordinary property table: a table read first turns
// the record into an ordinary object, and an operation on two tables declines.
import {
  i32Const as n,
  globalGet,
  miss,
  eqz,
  localGet as get,
  localSet as set,
  localTee as tee,
  objectAs,
  objectIs,
  nullableRef,
  objectNull,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { OBJECT_FIELD as O, OBJECT_FIELD_COUNT } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { FuncTypeDef, TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { mayReplaceTable, type NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { codeRows, mayContain, rowsOf, seek } from "../../../wasm/physical/code-columns.js";
import { opNumber } from "../../../wasm/physical/operation-numbers.js";
import { distinctTypes } from "../../../wasm/physical/canonical-types.js";
import type { PhysicalTypeEntry } from "../../../wasm/physical/type-layout.js";
import { deferArrayTable } from "./array-reads.js";

const FIELD_READ = opNumber("record.get");
const FIELD_READS = seek(["record.get"]);
const FIELD_ACCESSES = seek(["record.get", "record.set"]);

type Fn = WasmFunction<NeutralInstr>;
export type RecordModule = PhysicalModuleStorage<NeutralInstr> & {
  readonly privateRecordReaders?: ReadonlySet<string>;
};

export type RewriteChildren = (op: NeutralInstr, rewrite: (a: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;

export type Block = Extract<NeutralInstr, { op: "block" }>;

/** A record is a subtype of the ordinary object, whose property table is null until it becomes an ordinary object. */
type TableOwner = Pick<NativeReceiverSlots, "object" | "propMap"> & { readonly record: number };

export type LiveRecord = Pick<NativeReceiverSlots, "object" | "state"> & {
  readonly record: number;
  readonly retireBeforeFlags?: boolean;
};

/** A miss exits the innermost block before publishing a value or invoking user code. */
export function guardRecord(d: LiveRecord, receiver: number, owner: number, checkMap: boolean): NeutralInstr[] {
  const ref = get(receiver);
  const receiverGuard = [ref, objectIs(d.record), eqz, miss, ref, objectAs(d.record)];
  // Without a map test, the caller must prove a nonempty live shape. An
  // effective flags store first retires that shape. A type test alone is
  // insufficient since the object keeps its identity after materialization.
  if (!checkMap && d.retireBeforeFlags) return [...receiverGuard, set(owner), ...realmReady(d)];
  return [
    ...receiverGuard,
    ...(checkMap
      ? [tee(owner), recordGet(d.object, O.props), { op: "object.is_null" } as const, eqz, miss, get(owner)]
      : [tee(owner)]),
    ...extensible(d),
  ];
}

/** Leaves where the object on the stack is not extensible, or the realm is not complete. */
const extensible = (d: LiveRecord): NeutralInstr[] => [recordGet(d.object, O.flags), miss, ...realmReady(d)];

const realmReady = (d: LiveRecord): NeutralInstr[] => [
  globalGet(d.state),
  n(BUILTIN_REALM_INITIALIZED),
  { op: "i32.ne" },
  miss,
];

export const guardExtensible = (d: LiveRecord, owner: number): NeutralInstr[] => [get(owner), ...extensible(d)];

export function guardLiveRecord(d: LiveRecord, receiver: number, owner: number): NeutralInstr[] {
  return guardRecord(d, receiver, owner, true);
}

/** Changes functions of `functions` in place, where the program has them, by their signatures in `types`. */
export const functionRewriter =
  (functions: Fn[], types: readonly { readonly definition: TypeDef }[]) =>
  (index: number | undefined, change: (fn: Fn, type: FuncTypeDef) => Fn): void => {
    if (index === undefined) return;
    const fn = functions[index]!;
    functions[index] = change(fn, types[fn.typeIdx]!.definition as FuncTypeDef);
  };

/** Both projections start records with a null ordinary property table. */
export function recordParent(table: readonly PhysicalTypeEntry[], slots: NativeReceiverSlots) {
  const parent = table[slots.object]?.definition;
  if (parent?.kind !== "struct" || parent.final || parent.superTypeIdx !== -1) return;
  if (parent.fields.length < OBJECT_FIELD_COUNT) return;
  const props = parent.fields[O.props];
  return props?.mutable && props.type.kind === "ref_null" && props.type.typeIdx === slots.propMap ? parent : undefined;
}

/** Only reads of the actual property table need an escape. Count, prototype, flags and
 * nextSeq remain up to date, including during reentrant calls from user code. */
export function mapReaders(
  mod: PhysicalModuleStorage<NeutralInstr>,
  d: NativeReceiverSlots,
  closed?: readonly PhysicalTypeEntry[],
) {
  const array = d.arrays && closed?.[d.arrays.type]?.definition;
  let eligible = array?.kind === "struct" && array.final && array.superTypeIdx === d.object;
  const readers = new Set<number>();
  for (const [i, fn] of mod.functions.entries()) {
    for (const row of rowsOf(fn.body, FIELD_ACCESSES)) {
      const { op, operand, detail } = codeRows();
      if (detail[row] !== O.props) continue;
      // Direct subtype access bypasses the ordinary barrier. Only arrays must stay eager.
      if (operand[row] === d.arrays?.type) eligible = false;
      if (operand[row] !== d.object) continue;
      if (op[row] === FIELD_READ) readers.add(i);
      else if (!mayReplaceTable(d, i)) return;
    }
  }
  return {
    readers,
    deferArrays: (types: TypeDef[], functions: Fn[]) =>
      eligible && d.arrays && distinctTypes(types, [d.arrays.type]) ? deferArrayTable(d, types, functions) : undefined,
  };
}

/** Retain the ordinary non-null load in place. The slow edge sees the original operand
 * once even if the caller got it via an effectful expression. */
function mapRead(d: TableOwner, expand: number, base: number, table: number, arrayExpand?: number): NeutralInstr[] {
  const select = (yes: NeutralInstr[], no: NeutralInstr[]): NeutralInstr => ({
    op: "if",
    blockType: { kind: "val", type: nullableRef(d.propMap) },
    then: yes,
    else: no,
  });
  const record = [get(base), objectAs(d.record), { op: "call", funcIdx: expand } as const];
  const other = arrayExpand === undefined ? [get(table)] : [get(base), { op: "call", funcIdx: arrayExpand } as const];
  return [
    tee(base),
    recordGet(d.object, O.props),
    tee(table),
    { op: "object.is_null" },
    select([get(base), objectIs(d.record), select(record, other)], [get(table)]),
  ];
}

export function exposeMap(
  fn: WasmFunction<NeutralInstr>,
  arity: number,
  d: TableOwner,
  expand: number,
  children: RewriteChildren,
  arrayExpand?: number,
): WasmFunction<NeutralInstr> {
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  const base = arity + fn.locals.length;
  const read = mapRead(d, expand, base, base + 1, arrayExpand);
  function rewrite(a: NeutralInstr[]): NeutralInstr[] {
    if (!mayContain(a, FIELD_READS)) return a;
    const cached = memo.get(a);
    if (cached) return cached;
    const out: NeutralInstr[] = [];
    memo.set(a, out);
    for (const op of a) {
      if (op.op === "record.get" && op.type === d.object && op.field === O.props) out.push(...read);
      else out.push(children(op, rewrite));
    }
    return out;
  }
  return {
    ...fn,
    locals: [
      ...fn.locals,
      { name: "mapOwner", type: nullableRef(d.object) },
      { name: "originalTable", type: nullableRef(d.propMap) },
    ],
    body: rewrite(fn.body),
  };
}

/** A grouped copy reads both tables. Answer "not copied" for a record, so the caller reads and writes one by one. */
export function leaveRecord(
  fn: WasmFunction<NeutralInstr>,
  { params, results }: FuncTypeDef,
  d: LiveRecord,
): WasmFunction<NeutralInstr> {
  const guard = guardLiveRecord(d, 0, params.length + fn.locals.length);
  const missed = results[0]?.kind === "i32" ? n(0) : objectNull(flags.noneHeap);
  const body: NeutralInstr = { op: "block", blockType: { kind: "empty" }, body: [...guard, missed, { op: "return" }] };
  return { ...fn, locals: [...fn.locals, { name: "record", type: nullableRef(d.record) }], body: [body, ...fn.body] };
}

/** The training probe copies a pure prefix of the original getter. Skip only a missing
 * table. Once materialized, the same object can hit at this very site again. */
export function profileProbe(fast: Block, object: number): Block | undefined {
  const i = fast.body.findIndex((op) => op.op === "record.get" && op.type === object && op.field === O.props);
  const save = fast.body[i + 1];
  if (i < 0 || save?.op !== "local.set") return;
  return {
    ...fast,
    body: [
      ...fast.body.slice(0, i + 2),
      get(save.index),
      { op: "object.is_null" },
      { op: "br_if", depth: 0 },
      ...fast.body.slice(i + 2),
    ],
  };
}
