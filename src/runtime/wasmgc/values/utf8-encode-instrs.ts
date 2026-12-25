// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** UTF-16 to UTF-8 (RFC 3629), as `encodeURI` (#8572) and the output of a WASI command (#8920) write it. */
import type { Conditional, LoweredInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const, ifEmpty, localGet, localSet, shifted } from "./emit-idioms.js";

export const HIGH_SURROGATE = 0xd800;
export const LOW_SURROGATE = 0xdc00;
export const FIRST_ASTRAL = 0x10000;
/** The marker bits of a lead octet, by the length of its sequence. */
const LEAD_OCTET = { 1: 0, 2: 0xc0, 3: 0xe0, 4: 0xf0 } as const;
export const CONTINUATION_OCTET = 0x80;

/** `local & mask === value`, an i32 truth value. */
export const masked = (local: number, mask: number, value: number): PlainInstr[] => [
  localGet(local),
  i32Const(mask),
  { op: "i32.and" },
  i32Const(value),
  { op: "i32.eq" },
];

/** The code point of the surrogates in `high` and `low`, into `point`. */
export const joinSurrogates = (high: number, low: number, point: number): PlainInstr[] => [
  localGet(high),
  i32Const(HIGH_SURROGATE),
  { op: "i32.sub" },
  i32Const(10),
  { op: "i32.shl" },
  localGet(low),
  i32Const(LOW_SURROGATE),
  { op: "i32.sub" },
  { op: "i32.add" },
  i32Const(FIRST_ASTRAL),
  { op: "i32.add" },
  localSet(point),
];

type Encoded<I extends LoweredInstr> = (I | PlainInstr | Conditional<I>)[];

/** `put` for each octet of the code point in `point`; it gets the code that leaves the octet, an i32. */
export function utf8Sequence<I extends LoweredInstr>(point: number, put: (octet: PlainInstr[]) => I[]): Encoded<I> {
  const sequence = (length: keyof typeof LEAD_OCTET): I[] =>
    Array.from({ length }, (_, position) => {
      const shift = 6 * (length - 1 - position);
      const lead: PlainInstr[] = [localGet(point), i32Const(shift), { op: "i32.shr_u" }, i32Const(LEAD_OCTET[length])];
      const continuation = [...shifted(point, shift, 0x3f), i32Const(CONTINUATION_OCTET)];
      return put([...(position === 0 ? lead : continuation), { op: "i32.or" }]);
    }).flat();
  const upTo = (last: number, then: I[], otherwise: Encoded<I>): Encoded<I> => [
    localGet(point),
    i32Const(last),
    { op: "i32.le_u" },
    ifEmpty(then, otherwise as I[]),
  ];
  return upTo(0x7f, sequence(1), upTo(0x7ff, sequence(2), upTo(0xffff, sequence(3), sequence(4))));
}
