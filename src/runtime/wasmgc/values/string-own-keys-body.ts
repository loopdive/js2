// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";

export interface StringKeyOrderBindings {
  readonly propEntryType: number;
  readonly symbolType: number;
  readonly arrayIndex: number;
}
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const empty = { kind: "empty" } as const;
function checked<T extends object>(input: T, keys: readonly (keyof T)[]): T {
  const fields = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(fields).some((key) => !keys.includes(key as keyof T)))
    throw Error("String keys: unknown binding");
  return Object.fromEntries(
    keys.map((key) => {
      const field = fields[key as string];
      const v: unknown = field && Object.hasOwn(field, "value") ? field.value : undefined;
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 0xffffffff)
        throw Error("String keys: invalid/non-data binding " + String(key));
      return [key, v];
    }),
  ) as T;
}
const orderKeys = ["propEntryType", "symbolType", "arrayIndex"] as const;
const seqLess = (d: StringKeyOrderBindings): NeutralInstr[] => [
  get(0),
  { op: "record.get", type: d.propEntryType, field: 3 },
  get(1),
  { op: "record.get", type: d.propEntryType, field: 3 },
  { op: "i32.lt_u" },
];
/** Array indices first, then other strings, then symbols; creation sequence breaks non-index ties. */
export function buildStringKeyOrderDefinition(input: StringKeyOrderBindings): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  const d = checked(input, orderKeys);
  return {
    locals: [
      ...["leftKey", "rightKey"].map((name): LocalDef => ({ name, type: { kind: "anyref" } })),
      ...["leftSymbol", "rightSymbol"].map((name): LocalDef => ({ name, type: { kind: "i32" } })),
      ...["leftIndex", "rightIndex"].map((name): LocalDef => ({ name, type: { kind: "i64" } })),
    ],
    body: [
      get(0),
      { op: "record.get", type: d.propEntryType, field: 0 },
      { op: "local.tee", index: 2 },
      { op: "object.is", type: d.symbolType },
      set(4),
      get(1),
      { op: "record.get", type: d.propEntryType, field: 0 },
      { op: "local.tee", index: 3 },
      { op: "object.is", type: d.symbolType },
      set(5),
      get(4),
      get(5),
      { op: "i32.ne" },
      { op: "if", blockType: empty, then: [get(5), { op: "return" }] },
      get(4),
      { op: "if", blockType: empty, then: [...seqLess(d), { op: "return" }] },
      get(2),
      { op: "value.from_object" },
      { op: "call", funcIdx: d.arrayIndex },
      set(6),
      get(3),
      { op: "value.from_object" },
      { op: "call", funcIdx: d.arrayIndex },
      set(7),
      get(6),
      { op: "i64.const", value: 0n },
      { op: "i64.ge_s" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: [
          get(7),
          { op: "i64.const", value: 0n },
          { op: "i64.ge_s" },
          {
            op: "if",
            blockType: { kind: "val", type: { kind: "i32" } },
            then: [get(6), get(7), { op: "i64.lt_u" }],
            else: [n(1)],
          },
        ],
        else: [
          get(7),
          { op: "i64.const", value: 0n },
          { op: "i64.ge_s" },
          { op: "if", blockType: { kind: "val", type: { kind: "i32" } }, then: [n(0)], else: seqLess(d) },
        ],
      },
    ],
  };
}
