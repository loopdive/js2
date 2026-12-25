// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What every kind of record needs around the code that knows only the ordinary property table: a table read first turns
// the record into an ordinary object, and an operation on two tables declines.
import {
  i32Const as n,
  localGet as get,
  localTee as tee,
  nullableRef,
  objectNull,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { guardLiveRecord, type LiveRecord } from "./compact-record-access.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

export type RewriteChildren = (op: NeutralInstr, rewrite: (a: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;

/** A record is a subtype of the ordinary object, whose property table is null until it becomes an ordinary object. */
type TableOwner = Pick<NativeReceiverSlots, "object" | "propMap"> & { readonly record: number };

/** Only reads of the actual property table need an escape. Count, prototype, flags and
 * nextSeq remain up to date, including during reentrant calls from user code. */
export function mapReaders(
  mod: PhysicalModuleStorage<NeutralInstr>,
  d: Pick<NativeReceiverSlots, "object" | "grow">,
): Set<number> | undefined {
  const readers = new Set<number>();
  for (const [i, fn] of mod.functions.entries()) {
    let unknown = false;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "record.get" && op.type === d.object && op.field === O.props) readers.add(i);
      if (op.op === "record.set" && op.type === d.object && op.field === O.props && i !== d.grow) unknown = true;
    });
    if (unknown) return;
  }
  return readers;
}

/** Retain the ordinary non-null load in place. The slow edge sees the original operand
 * once even if the caller got it via an effectful expression. */
function mapRead(d: TableOwner, expand: number, base: number, table: number): NeutralInstr[] {
  return [
    tee(base),
    recordGet(d.object, O.props),
    tee(table),
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: nullableRef(d.propMap) },
      then: [
        get(base),
        { op: "object.is", type: d.record },
        {
          op: "if",
          blockType: { kind: "val", type: nullableRef(d.propMap) },
          then: [get(base), { op: "object.as", type: d.record }, { op: "call", funcIdx: expand }],
          else: [get(table)],
        },
      ],
      else: [get(table)],
    },
  ];
}

export function exposeMap(
  fn: WasmFunction<NeutralInstr>,
  arity: number,
  d: TableOwner,
  expand: number,
  children: RewriteChildren,
): WasmFunction<NeutralInstr> {
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  const base = arity + fn.locals.length;
  const read = mapRead(d, expand, base, base + 1);
  function rewrite(a: NeutralInstr[]): NeutralInstr[] {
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
