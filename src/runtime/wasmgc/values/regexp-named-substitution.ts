// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { ReplaceFrame } from "./realm-regexp-replace.js";
import { blockLoop, i32Const as int, ifEmpty as when, localGet as get, localSet as set } from "./emit-idioms.js";
import { REGEXP_PREPARED_NAMES_FIELD } from "./regexp-carrier-layouts.js";

/** GetSubstitution after a "$<". An unterminated token and an unnamed pattern preserve the literal text.
 * A complete token for an unknown or nonparticipating capture substitutes an empty string. */
export function namedSubstitution(f: ReplaceFrame): NeutralInstr[] {
  const { names, remaining, cursor, keySize, keyIndex, run, index, step, t } = f;
  const plus = (value: number, amount: number): NeutralInstr[] => [get(value), int(amount), { op: "i32.add" }];
  const advance = (value: number): NeutralInstr[] => [...plus(value, 1), set(value)];
  const word = (offset: NeutralInstr[]): NeutralInstr[] => [
    get(names),
    ...offset,
    { op: "sequence.get", type: f.d.words },
  ];
  const capture = (end: number): NeutralInstr[] =>
    f.slot([get(index), int(2), { op: "i32.mul" }, int(end), { op: "i32.add" }]);
  return [
    int(1),
    set(step),
    get(f.d.regexp),
    { op: "record.get", type: f.d.carrier, field: REGEXP_PREPARED_NAMES_FIELD },
    set(names),
    ...word([int(0)]),
    set(remaining),
    get(remaining),
    when([
      ...plus(t, 2),
      set(run),
      blockLoop([
        get(run),
        ...f.lengthOf(f.template),
        { op: "i32.ge_u" },
        { op: "br_if", depth: 1 },
        ...f.unit(f.template, [get(run)]),
        int(62),
        { op: "i32.eq" },
        { op: "br_if", depth: 1 },
        ...advance(run),
        { op: "br", depth: 0 },
      ]),
      get(run),
      ...f.lengthOf(f.template),
      { op: "i32.lt_u" },
      when([
        ...plus(run, 1),
        get(t),
        { op: "i32.sub" },
        set(step),
        int(0),
        set(f.count),
        int(1),
        set(cursor),
        blockLoop([
          get(remaining),
          { op: "i32.eqz" },
          { op: "br_if", depth: 1 },
          ...word([get(cursor)]),
          set(index),
          ...advance(cursor),
          ...word([get(cursor)]),
          set(keySize),
          ...advance(cursor),
          get(keySize),
          get(run),
          ...plus(t, 2),
          { op: "i32.sub" },
          { op: "i32.eq" },
          when([
            int(0),
            set(keyIndex),
            blockLoop([
              get(keyIndex),
              get(keySize),
              { op: "i32.ge_u" },
              { op: "br_if", depth: 1 },
              ...word([get(cursor), get(keyIndex), { op: "i32.add" }]),
              ...f.unit(f.template, [...plus(t, 2), get(keyIndex), { op: "i32.add" }]),
              { op: "i32.ne" },
              { op: "br_if", depth: 1 },
              ...advance(keyIndex),
              { op: "br", depth: 0 },
            ]),
            get(keyIndex),
            get(keySize),
            { op: "i32.eq" },
            when([
              ...capture(0),
              int(0),
              { op: "i32.ge_s" },
              when(f.segmentOf(f.d.subject, capture(0), capture(1))),
              { op: "br", depth: 3 },
            ]),
          ]),
          get(cursor),
          get(keySize),
          { op: "i32.add" },
          set(cursor),
          ...plus(remaining, -1),
          set(remaining),
          { op: "br", depth: 0 },
        ]),
      ]),
    ]),
  ];
}
