// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { equal } from "./sequence-scans.js";
import { castFlatReads, flattenLocals } from "./string-flat-params.js";
import { flatStringStart, type NativeStringLayout } from "./string-layouts.js";

export type StringEqualityLayout = Pick<
  NativeStringLayout,
  "nativeStrTypeIdx" | "nativeStrDataTypeIdx" | "anyStrTypeIdx" | "hashedStrTypeIdx"
>;

/** Exact donor core, before the canonical flat-access cast wrapper. */
function buildStringEqualityBody(layout: StringEqualityLayout, flattenHandle: number, lazy: boolean): NeutralInstr[] {
  const { nativeStrTypeIdx: strTypeIdx, nativeStrDataTypeIdx: strDataTypeIdx, hashedStrTypeIdx } = layout;
  const lenTypeIdx = lazy ? layout.anyStrTypeIdx : strTypeIdx;
  const flatten = flattenLocals(strTypeIdx, flattenHandle, [0, 1]);
  return [
    ...(lazy ? [] : flatten),
    // (#3673) identity fast path: same ref → equal. Literal interning gives
    // every literal site one shared struct, so comparisons against the same
    // interned literal (property-name probes, keyword checks) exit here
    // without touching the character data.
    { op: "local.get", index: 0 },
    { op: "local.get", index: 1 },
    { op: "object.same" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "i32.const", value: 1 }, { op: "return" }],
    },
    // len = a.len
    { op: "local.get", index: 0 },
    { op: "record.get", type: lenTypeIdx, field: 0 },
    { op: "local.tee", index: 2 }, // len

    // if a.len != b.len return 0
    { op: "local.get", index: 1 },
    { op: "record.get", type: lenTypeIdx, field: 0 },
    { op: "i32.ne" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "i32.const", value: 0 }, { op: "return" }],
    },

    // (#3673 round 9) Hash fast-reject: when BOTH sides are `$HashedString`
    // with computed hashes (interned literals bake theirs at compile time)
    // and the hashes differ, the strings cannot be equal — O(1) instead of
    // the char loop. Equal hashes (match or collision) fall through to the
    // authoritative char compare. The `__extern_get` member-ladder arms
    // compare an interned probe key against interned field-name constants
    // bucketed by length + first char, so this reject does the real work.
    ...(hashedStrTypeIdx >= 0
      ? ([
          { op: "local.get", index: 0 },
          { op: "object.is", type: hashedStrTypeIdx },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              { op: "local.get", index: 1 },
              { op: "object.is", type: hashedStrTypeIdx },
              {
                op: "if",
                blockType: { kind: "empty" },
                then: [
                  { op: "local.get", index: 0 },
                  { op: "object.as", type: hashedStrTypeIdx },
                  { op: "record.get", type: hashedStrTypeIdx, field: 3 },
                  { op: "local.tee", index: 8 },
                  {
                    op: "if",
                    blockType: { kind: "empty" },
                    then: [
                      { op: "local.get", index: 1 },
                      { op: "object.as", type: hashedStrTypeIdx },
                      { op: "record.get", type: hashedStrTypeIdx, field: 3 },
                      { op: "local.tee", index: 9 },
                      {
                        op: "if",
                        blockType: { kind: "empty" },
                        then: [
                          { op: "local.get", index: 8 },
                          { op: "local.get", index: 9 },
                          { op: "i32.ne" },
                          {
                            op: "if",
                            blockType: { kind: "empty" },
                            then: [{ op: "i32.const", value: 0 }, { op: "return" }],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ] satisfies NeutralInstr[])
      : []),

    // (#4157) Everything above answered without a flat buffer; the scan below
    // is the first consumer of `off`/`data`.
    ...(lazy ? flatten : []),

    ...flatStringStart(0, strTypeIdx),
    ...flatStringStart(1, strTypeIdx),
    { op: "local.get", index: 2 },
    equal(strDataTypeIdx, { a: 4, aStart: 6, b: 5, bStart: 7, count: 2, at: 3 }),
  ];
}

function buildStringEqualityLocals(layout: StringEqualityLayout): LocalDef[] {
  return [
    { name: "len", type: { kind: "i32" } },
    { name: "i", type: { kind: "i32" } },
    { name: "aData", type: { kind: "ref", typeIdx: layout.nativeStrDataTypeIdx } },
    { name: "bData", type: { kind: "ref", typeIdx: layout.nativeStrDataTypeIdx } },
    { name: "aOff", type: { kind: "i32" } },
    { name: "bOff", type: { kind: "i32" } },
    { name: "aHash", type: { kind: "i32" } },
    { name: "bHash", type: { kind: "i32" } },
  ];
}

/** Explicit lazy policy and concrete flatten handle; no codegen context or ambient flag. */
export function buildStringEqualityDefinition(
  layout: StringEqualityLayout,
  flattenHandle: number,
  lazy: boolean,
): NeutralFunction {
  return {
    locals: buildStringEqualityLocals(layout),
    body: castFlatReads(buildStringEqualityBody(layout, flattenHandle, lazy), layout.nativeStrTypeIdx),
  };
}
