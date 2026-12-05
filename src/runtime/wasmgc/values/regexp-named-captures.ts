// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import { i32Const as i32, localGet as get, localSet as put } from "./emit-idioms.js";
import { REGEXP_PREPARED_NAMES_FIELD } from "./regexp-carrier-layouts.js";
import type { RegExpResultOperands } from "./realm-regexp-result.js";
const call = (funcIdx: number): Instr => ({ op: "call", funcIdx });
function loopUntil(done: Instr[], step: Instr[]): Instr {
  const blockType = { kind: "empty" } as const;
  return {
    op: "block",
    blockType,
    body: [
      {
        op: "loop",
        blockType,
        body: [...done, { op: "br_if", depth: 1 }, ...step, { op: "br", depth: 0 }],
      },
    ],
  };
}

function increment(slot: number, amount: Instr[] = [i32(1)]): Instr[] {
  return [get(slot), ...amount, { op: "i32.add" }, put(slot)];
}

export function namedRegExpCaptures(
  d: RegExpResultOperands,
  group: number,
  capture: Instr[],
  local: (name: string, type: ValType) => number,
): Instr[] {
  const num = { kind: "i32" } as const;
  const table = local("capture-names", { kind: "ref", typeIdx: d.words });
  const output = local("named-captures", { kind: "externref" });
  const [remaining, position, size, index] = ["names-left", "name-position", "name-length", "name-index"].map((n) =>
    local(n, num),
  );
  const backing = local("name-storage", { kind: "ref", typeIdx: d.units });
  const flat = d.flatString,
    i16Array = d.units;
  const names: Instr[] = [
    get(d.regexp),
    { op: "struct.get", typeIdx: d.carrier, fieldIdx: REGEXP_PREPARED_NAMES_FIELD },
  ];
  const at = (offset: Instr[]): Instr[] => [get(table), ...offset, { op: "array.get", typeIdx: d.words }];
  const key: Instr[] = [
    get(size),
    { op: "array.new_default", typeIdx: i16Array },
    put(backing),
    i32(0),
    put(index),
    loopUntil(
      [get(index), get(size), { op: "i32.ge_u" }],
      [
        get(backing),
        get(index),
        ...at([get(position), get(index), { op: "i32.add" }]),
        { op: "array.set", typeIdx: i16Array },
        ...increment(index),
      ],
    ),
    get(size),
    i32(0),
    get(backing),
    { op: "struct.new", typeIdx: flat },
    { op: "extern.convert_any" },
  ];
  return [
    ...names,
    put(table),
    ...at([i32(0)]),
    { op: "local.tee", index: remaining },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [
        call(d.createNull),
        put(output),
        i32(1),
        put(position),
        loopUntil(
          [get(remaining), { op: "i32.eqz" }],
          [
            ...at([get(position)]),
            put(group),
            ...increment(position),
            ...at([get(position)]),
            put(size),
            ...increment(position),
            get(output),
            ...key,
            ...capture,
            { op: "f64.const", value: FULL_DATA_DESCRIPTOR },
            call(d.defineData),
            ...increment(position, [get(size)]),
            ...increment(remaining, [i32(-1)]),
          ],
        ),
        get(output),
      ],
      else: [...d.undefinedValue],
    },
  ];
}
