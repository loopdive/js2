// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const, ifEmpty, localGet, localTee, objectAs, objectIs, recordGet } from "./emit-idioms.js";
import { equal } from "./sequence-scans.js";
import { castFlatReads, flattenLocals } from "./string-flat-params.js";
import {
  flatStringStart,
  HASHED_STRING_HASH_FIELD,
  NATIVE_STR_FIELD_LEN,
  type NativeStringLayout,
} from "./string-layouts.js";

export type StringEqualityLayout = Pick<
  NativeStringLayout,
  "nativeStrTypeIdx" | "nativeStrDataTypeIdx" | "anyStrTypeIdx" | "hashedStrTypeIdx"
>;

const LOCALS = ["len", "i", "aData", "bData", "aOff", "bOff", "aHash", "bHash"] as const;
const [A, B, LEN, AT, A_DATA, B_DATA, A_OFF, B_OFF, A_HASH, B_HASH] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const DIFFERENT: NeutralInstr = ifEmpty<NeutralInstr>([i32Const(0), { op: "return" }]);

/**
 * (#3673) Two strings whose hashes are both known and differ are not the same: no look at the units, as for a key
 * against the names of a record. Equal hashes say nothing.
 */
function rejectByHash(hashed: number): NeutralInstr[] {
  const ifHashed = (text: number, hash: number, then: NeutralInstr[]): NeutralInstr[] => [
    ...[localGet(text), objectAs(hashed), recordGet(hashed, HASHED_STRING_HASH_FIELD), localTee(hash)],
    ifEmpty(then),
  ];
  const compare = [localGet(A_HASH), localGet(B_HASH), { op: "i32.ne" } as const, DIFFERENT];
  return [
    ...[localGet(A), objectIs(hashed)],
    ifEmpty<NeutralInstr>([
      ...[localGet(B), objectIs(hashed)],
      ifEmpty(ifHashed(A, A_HASH, ifHashed(B, B_HASH, compare))),
    ]),
  ];
}

/** `lazy`: the strings are flattened only where their units are compared. */
function buildStringEqualityBody(layout: StringEqualityLayout, flattenHandle: number, lazy: boolean): NeutralInstr[] {
  const { nativeStrTypeIdx: strTypeIdx, nativeStrDataTypeIdx: strDataTypeIdx, hashedStrTypeIdx } = layout;
  const lenTypeIdx = lazy ? layout.anyStrTypeIdx : strTypeIdx;
  const flatten = flattenLocals(strTypeIdx, flattenHandle, [A, B]);
  return [
    ...(lazy ? [] : flatten),
    // (#3673) Each literal is one string in the whole program, so the same text is often the same reference.
    localGet(A),
    localGet(B),
    { op: "object.same" },
    ifEmpty<NeutralInstr>([i32Const(1), { op: "return" }]),
    ...[localGet(A), recordGet(lenTypeIdx, NATIVE_STR_FIELD_LEN), localTee(LEN)],
    ...[localGet(B), recordGet(lenTypeIdx, NATIVE_STR_FIELD_LEN)],
    { op: "i32.ne" },
    DIFFERENT,
    ...(hashedStrTypeIdx >= 0 ? rejectByHash(hashedStrTypeIdx) : []),
    ...(lazy ? flatten : []),
    ...flatStringStart(A, strTypeIdx),
    ...flatStringStart(B, strTypeIdx),
    localGet(LEN),
    equal(strDataTypeIdx, { a: A_DATA, aStart: A_OFF, b: B_DATA, bStart: B_OFF, count: LEN, at: AT }),
  ];
}

/** Explicit lazy policy and concrete flatten handle; no codegen context or ambient flag. */
export function buildStringEqualityDefinition(
  layout: StringEqualityLayout,
  flattenHandle: number,
  lazy: boolean,
): NeutralFunction {
  const units = { kind: "ref", typeIdx: layout.nativeStrDataTypeIdx } as const;
  return {
    locals: LOCALS.map((name) => ({ name, type: name.endsWith("Data") ? units : { kind: "i32" } })),
    body: castFlatReads(buildStringEqualityBody(layout, flattenHandle, lazy), layout.nativeStrTypeIdx),
  };
}
