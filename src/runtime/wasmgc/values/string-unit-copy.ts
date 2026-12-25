// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { counterLoopInstrs, i32Const, ifEmpty, localGet as get, localSet as set } from "./emit-idioms.js";
import { NATIVE_STR_FIELD_DATA, NATIVE_STR_FIELD_OFF, flatStringField } from "./string-layouts.js";

/** An engine calls out for `sequence.copy`, which costs more than writing this many code units one by one. */
const WRITTEN_ONE_BY_ONE = 16;

/**
 * Copies `count` code units from `source[from]` on to `target[to]` on. Every operand is a local. `cursor` is a spare
 * i32 local; the two sequences are not null.
 */
function copyStringUnits(
  dataType: TypeHandle,
  at: {
    readonly target: number;
    readonly to: number;
    readonly source: number;
    readonly from: number;
    readonly count: number;
    readonly cursor: number;
  },
): NeutralInstr[] {
  const place = (sequence: number, start: number): NeutralInstr[] => [
    get(sequence),
    get(start),
    get(at.cursor),
    { op: "i32.add" },
  ];
  return [
    get(at.count),
    i32Const(WRITTEN_ONE_BY_ONE),
    { op: "i32.le_u" },
    ifEmpty<NeutralInstr>(
      [
        i32Const(0),
        set(at.cursor),
        ...counterLoopInstrs<NeutralInstr>({
          i: at.cursor,
          bound: [get(at.count)],
          body: [
            ...place(at.target, at.to),
            ...place(at.source, at.from),
            { op: "sequence.get_unsigned", type: dataType },
            { op: "sequence.set", type: dataType },
          ],
        }),
      ],
      [
        get(at.target),
        get(at.to),
        get(at.source),
        get(at.from),
        get(at.count),
        { op: "sequence.copy", to: dataType, from: dataType },
      ],
    ),
  ];
}

/** The locals of {@link copyFlat}: where the copy goes, and three to work with. */
export interface FlatCopyLocals {
  readonly data: number;
  readonly at: number;
  readonly source: number;
  readonly from: number;
  readonly cursor: number;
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
