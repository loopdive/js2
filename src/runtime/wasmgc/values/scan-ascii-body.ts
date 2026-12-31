// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A cursor that moves over a string while each code unit is in a set of ASCII characters. */
import { ASCII_SCAN_ACCEPTED, ASCII_SCAN_STOPS } from "../../../shared/contracts/ascii-scan.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const as n, localGet as get, localSet as set, localTee as tee } from "./emit-idioms.js";
import { flatStringParams } from "./string-flat-params.js";
import { NATIVE_STR_FIELD_DATA, NATIVE_STR_FIELD_OFF, type NativeStringLayout } from "./string-layouts.js";

const ASCII_LIMIT = 128;
const empty = { kind: "empty" } as const;

/** `js.object.scan-ascii` (`ascii-scan.ts`). */
export function buildScanAsciiDefinition(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">,
  flattenHandle: number,
  carrierStringType: number,
): NeutralFunction {
  const { nativeStrTypeIdx: flat, nativeStrDataTypeIdx: units } = layout;
  const i32 = { kind: "i32" } as const;
  const i64 = { kind: "i64" } as const;
  const { sources, slots, locals, preamble } = flatStringParams(
    flat,
    flattenHandle,
    ["text"],
    {
      params: ["text", "start", "terminator", "stopsAtEnd", "a0", "a1", "a2", "a3", "s0", "s1", "s2", "s3"],
      locals: [
        { name: "length", type: i32 },
        { name: "offset", type: i32 },
        { name: "data", type: { kind: "ref_null", typeIdx: units } },
        { name: "cursor", type: i32 },
        { name: "unit", type: i32 },
        { name: "low", type: i64 },
        { name: "high", type: i64 },
      ],
    },
    carrierStringType,
  );
  const [text] = sources as [number];
  const { start, terminator, stopsAtEnd, length, offset, data, cursor, unit, low, high } = slots;
  const field = (index: number, into: number): NeutralInstr[] => [
    get(text),
    { op: "record.get", type: flat, field: index },
    set(into),
  ];
  /** Two of the four words as one, for the characters below 64 or those above. */
  const pair = (first: number, into: number): NeutralInstr[] => [
    get(first),
    { op: "i64.extend_i32_u" },
    get(first + 1),
    { op: "i64.extend_i32_u" },
    { op: "i64.const", value: 32n },
    { op: "i64.shl" },
    { op: "i64.or" },
    set(into),
  ];
  const load = (first: number): NeutralInstr[] => [...pair(first, low), ...pair(first + 2, high)];
  const isInSet: NeutralInstr[] = [
    get(high),
    get(low),
    get(unit),
    n(ASCII_LIMIT / 2),
    { op: "i32.and" },
    { op: "select" },
    get(unit),
    { op: "i64.extend_i32_u" },
    { op: "i64.shr_u" },
    { op: "i32.wrap_i64" },
    n(1),
    { op: "i32.and" },
  ];
  /** The cursor, or its complement where `stops` is 1. */
  const answer = (stops: NeutralInstr[]): NeutralInstr[] => [
    get(cursor),
    n(0),
    ...stops,
    { op: "i32.sub" },
    { op: "i32.xor" },
  ];
  const leave = (stops: NeutralInstr): NeutralInstr => ({
    op: "if",
    blockType: empty,
    then: [...answer([stops]), { op: "return" }],
  });
  const step: NeutralInstr[] = [
    get(cursor),
    get(length),
    { op: "i32.ge_u" },
    leave(get(stopsAtEnd)),
    get(data),
    get(offset),
    get(cursor),
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: units },
    tee(unit),
    get(terminator),
    { op: "i32.eq" },
    leave(n(1)),
    get(unit),
    n(ASCII_LIMIT),
    { op: "i32.ge_u" },
    { op: "br_if", depth: 1 },
    ...isInSet,
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
    get(cursor),
    n(1),
    { op: "i32.add" },
    set(cursor),
    { op: "br", depth: 0 },
  ];
  const body: NeutralInstr[] = [
    ...preamble,
    ...field(0, length),
    get(start),
    get(length),
    { op: "i32.gt_u" },
    { op: "if", blockType: empty, then: [get(start), { op: "return" }] },
    ...field(NATIVE_STR_FIELD_OFF, offset),
    ...field(NATIVE_STR_FIELD_DATA, data),
    get(start),
    set(cursor),
    ...load(ASCII_SCAN_ACCEPTED),
    { op: "block", blockType: empty, body: [{ op: "loop", blockType: empty, body: step }] },
    ...load(ASCII_SCAN_STOPS),
    ...answer([get(unit), n(ASCII_LIMIT), { op: "i32.lt_u" }, ...isInSet, { op: "i32.and" }]),
  ];
  return { locals, body };
}
