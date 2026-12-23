// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  COMPARABLE_OBJECT,
  SMALL_INTEGER,
  type NeutralInstr,
  type PlainInstr,
} from "../../../wasm/model/neutral-instructions.js";

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const tee = (index: number): PlainInstr => ({ op: "local.tee", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const wide = (value: bigint): PlainInstr => ({ op: "i64.const", value });
const miss = (depth: number): PlainInstr => ({ op: "br_if", depth });
const empty = { kind: "empty" } as const;

interface RadixCursor {
  readonly raw: number;
  readonly start: number;
  readonly cursor: number;
  readonly length: number;
  readonly character: number;
  readonly radix: number;
  readonly digit: number;
  readonly last: number;
  readonly total: number;
  readonly end: number;
  readonly fixed: number;
}

/** Leave both destination locals and the JavaScript cursor untouched on a miss. */
export function buildAsciiRadixReduction(
  f: RadixCursor,
  readCode: readonly NeutralInstr[],
  publish: readonly NeutralInstr[],
  undefinedGlobal: number,
): NeutralInstr[] {
  const classify: NeutralInstr[] = [
    get(f.character),
    n(48),
    { op: "i32.sub" },
    tee(f.digit),
    n(9),
    { op: "i32.gt_u" },
    {
      op: "if",
      blockType: empty,
      then: [
        get(f.character),
        n(32),
        { op: "i32.or" },
        n(97),
        { op: "i32.sub" },
        tee(f.digit),
        n(5),
        { op: "i32.gt_u" },
        miss(2),
        get(f.digit),
        n(10),
        { op: "i32.add" },
        set(f.digit),
      ],
    },
  ];
  const step: NeutralInstr[] = [
    get(f.cursor),
    get(f.end),
    { op: "i32.ge_u" },
    miss(1),
    ...readCode,
    tee(f.character),
    n(127),
    { op: "i32.gt_u" },
    miss(2),
    get(f.character),
    get(5),
    { op: "i32.eq" },
    miss(2),
    ...classify,
    get(f.digit),
    get(f.radix),
    { op: "i32.ge_u" },
    miss(1),
    get(f.total),
    get(f.radix),
    { op: "i64.extend_i32_u" },
    { op: "i64.mul" },
    get(f.digit),
    { op: "i64.extend_i32_u" },
    { op: "i64.add" },
    tee(f.total),
    wide(0x3fffffffn),
    { op: "i64.gt_u" },
    miss(2),
    get(f.character),
    set(f.last),
    get(f.cursor),
    n(1),
    { op: "i32.add" },
    set(f.cursor),
    { op: "br", depth: 0 },
  ];
  return [
    get(3),
    { op: "value.to_object" },
    tee(f.raw),
    { op: "object.is", type: SMALL_INTEGER },
    { op: "i32.eqz" },
    miss(0),
    get(f.raw),
    { op: "object.as", type: SMALL_INTEGER },
    { op: "integer.unbox" },
    tee(f.radix),
    n(2),
    { op: "i32.sub" },
    n(14),
    { op: "i32.gt_u" },
    miss(0),
    get(4),
    { op: "value.to_object" },
    tee(f.raw),
    { op: "object.is", type: SMALL_INTEGER },
    tee(f.fixed),
    {
      op: "if",
      blockType: empty,
      then: [
        get(f.raw),
        { op: "object.as", type: SMALL_INTEGER },
        { op: "integer.unbox" },
        tee(f.end),
        n(0),
        { op: "i32.le_s" },
        miss(1),
        get(f.end),
        get(f.start),
        { op: "i32.add" },
        tee(f.end),
        get(f.length),
        { op: "i32.gt_u" },
        miss(1),
      ],
      else: [
        get(f.raw),
        { op: "object.is", type: COMPARABLE_OBJECT },
        { op: "i32.eqz" },
        miss(1),
        get(f.raw),
        { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
        { op: "global.get", index: undefinedGlobal },
        { op: "object.same" },
        { op: "i32.eqz" },
        miss(1),
        get(f.length),
        set(f.end),
      ],
    },
    { op: "block", blockType: empty, body: [{ op: "loop", blockType: empty, body: step }] },
    get(f.cursor),
    get(f.end),
    { op: "i32.ne" },
    get(f.fixed),
    { op: "i32.and" },
    miss(0),
    get(f.cursor),
    get(f.start),
    { op: "i32.eq" },
    miss(0),
    ...publish,
    get(f.last),
    { op: "i64.extend_i32_u" },
    wide(32n),
    { op: "i64.shl" },
    get(f.total),
    { op: "i64.or" },
    { op: "f64.convert_i64_u" },
  ];
}
