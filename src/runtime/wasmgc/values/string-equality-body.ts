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

/**
 * Whether two strings are the same: the same reference, else what `rest` says. (#3673) Each literal is one string in the
 * whole program, so the same text is often the same reference. Small enough for a copy in its callers.
 */
export const buildStringEqualityFront = (rest: number): NeutralFunction => ({
  locals: [],
  body: [
    ...[localGet(A), localGet(B), { op: "object.same" } as const],
    ifEmpty<NeutralInstr>([i32Const(1), { op: "return" }]),
    ...[localGet(A), localGet(B), { op: "call", funcIdx: rest } as const],
  ],
});

/** For two references: the lengths, then the hashes, then the units, for which alone the strings are flattened. */
export function buildStringEqualityRest(layout: StringEqualityLayout, flattenHandle: number): NeutralFunction {
  const { nativeStrTypeIdx: strTypeIdx, nativeStrDataTypeIdx: strDataTypeIdx, hashedStrTypeIdx } = layout;
  const length = (text: number) => [localGet(text), recordGet(layout.anyStrTypeIdx, NATIVE_STR_FIELD_LEN)];
  const units = { kind: "ref", typeIdx: strDataTypeIdx } as const;
  const body: NeutralInstr[] = [
    ...[...length(A), localTee(LEN), ...length(B), { op: "i32.ne" } as const, DIFFERENT],
    ...(hashedStrTypeIdx >= 0 ? rejectByHash(hashedStrTypeIdx) : []),
    ...flattenLocals(strTypeIdx, flattenHandle, [A, B]),
    ...flatStringStart(A, strTypeIdx),
    ...flatStringStart(B, strTypeIdx),
    localGet(LEN),
    equal(strDataTypeIdx, { a: A_DATA, aStart: A_OFF, b: B_DATA, bStart: B_OFF, count: LEN, at: AT }),
  ];
  return {
    locals: LOCALS.map((name) => ({ name, type: name.endsWith("Data") ? units : { kind: "i32" } })),
    body: castFlatReads(body, strTypeIdx),
  };
}
