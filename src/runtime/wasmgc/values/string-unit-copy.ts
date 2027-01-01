// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  counterLoopInstrs,
  objectAs,
  objectIs,
  i32Const,
  ifEmpty,
  localGet as get,
  localSet as set,
} from "./emit-idioms.js";
import { NATIVE_STR_FIELD_DATA, NATIVE_STR_FIELD_OFF, flatStringField } from "./string-layouts.js";

/** An engine calls out for `sequence.copy`, which costs more than writing this many code units one by one. */
export const WRITTEN_ONE_BY_ONE = 16;

/**
 * Copies `count` code units from `source[from]` on to `target[to]` on. Every operand is a local. `cursor` is a spare
 * i32 local for scalar loops. Omit it for linear batches. Both sequences are non-null.
 */
export function copyStringUnits(
  dataType: TypeHandle,
  at: {
    readonly target: number;
    readonly to: number;
    readonly source: number;
    readonly from: number;
    readonly count: number;
    readonly cursor?: number;
  },
): NeutralInstr[] {
  const bulk: NeutralInstr[] = [
    get(at.target),
    get(at.to),
    get(at.source),
    get(at.from),
    get(at.count),
    { op: "sequence.copy", to: dataType, from: dataType },
  ];
  const cursor = at.cursor;
  const place = (sequence: number, start: number): NeutralInstr[] => [
    get(sequence),
    get(start),
    ...(cursor === undefined ? [] : [get(cursor), { op: "i32.add" as const }]),
  ];
  const unit: NeutralInstr[] = [
    ...place(at.target, at.to),
    ...place(at.source, at.from),
    { op: "sequence.get_unsigned", type: dataType },
    { op: "sequence.set", type: dataType },
  ];
  // Linear memory handles short ranges in the sequence helper. Keep a
  // one-unit separator inline without a loop or an out-of-line copy.
  if (cursor === undefined) return [get(at.count), i32Const(1), { op: "i32.eq" }, ifEmpty(unit, bulk)];
  return [
    get(at.count),
    i32Const(WRITTEN_ONE_BY_ONE),
    { op: "i32.le_u" },
    ifEmpty<NeutralInstr>(
      [
        i32Const(0),
        set(cursor),
        ...counterLoopInstrs<NeutralInstr>({
          i: cursor,
          bound: [get(at.count)],
          body: unit,
        }),
      ],
      bulk,
    ),
  ];
}

/** The locals of {@link copyFlat}: where the copy goes, and three to work with. */
export interface FlatCopyLocals {
  readonly data: number;
  readonly at: number;
  readonly source: number;
  readonly from: number;
  readonly cursor?: number;
}

/** The first `count` code units of the flat string in local `flat`, copied to `data` at `at`. */
export function copyFlat(
  { strTypeIdx, strDataTypeIdx }: { readonly strTypeIdx: TypeHandle; readonly strDataTypeIdx: TypeHandle },
  flat: number,
  count: number,
  { data, at, ...rest }: FlatCopyLocals,
): NeutralInstr[] {
  return [
    ...flatStringField(flat, strTypeIdx, NATIVE_STR_FIELD_DATA),
    set(rest.source),
    ...flatStringField(flat, strTypeIdx, NATIVE_STR_FIELD_OFF),
    set(rest.from),
    ...copyStringUnits(strDataTypeIdx, { target: data, to: at, count, ...rest }),
  ];
}

/** Test the flat representation before calling the general rope or encoded-string reader. */
export function flatOr(index: number, type: TypeHandle, fallback: NeutralInstr[]): NeutralInstr[] {
  return [
    get(index),
    objectIs(type),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "ref", typeIdx: type } },
      then: [get(index), objectAs(type)],
      else: fallback,
    },
  ];
}
