// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7693) The reads of a string primitive's own properties (§10.4.3.5 StringGetOwnProperty) for the member access of
 * `dynamic-member-access.ts`: its `length`, and at each index below it the string of the one code unit there (the
 * substring `charAt` also answers). A key that names no own property reads on, as the string's other keys do.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { isArrayIndexKey } from "./builtin-prototype-keys.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { carried } from "./dynamic-value-types.js";
import { PAST_THE_END, STRING_SUBSTRING, positions, stringLength, type Positions } from "./string-positions.js";

type Arm = (result: IrValueId) => IrInstr[];

/** Whether `name` may be a string's own key: its `length` or an index. */
export const isStringOwnKey = (name: string): boolean => name === "length" || isArrayIndexKey(name);

/** The read of the constant key `name` off the string `recv`; `absent` reads a key it does not own. */
export function stringConstantRead(
  b: MemberAccessBuilders,
  instr: IrInstr,
  recv: IrValueId,
  name: string,
  absent: Arm,
  result: IrValueId,
): IrInstr[] {
  if (name === "length") {
    const [text, length] = [b.fresh(), b.fresh()];
    return [
      b.intrinsic(instr, "js.value.as_string", [recv], text),
      stringLength(text, length),
      b.intrinsic(instr, "js.number.box", [length], result),
    ];
  }
  if (!isArrayIndexKey(name)) return absent(result);
  const index = (p: Positions, length: IrValueId) => {
    const at = p.constant(Math.min(Number(name), PAST_THE_END));
    return { at, isIndex: p.below(at, length) };
  };
  return indexRead(b, instr, recv, index, absent, result);
}

/**
 * The read of the computed `key` off the string `recv`: a Number that is an index of it reads its code unit; any other
 * Number reads its ToString, a canonical numeric key that names no built-in member, on `prototype` (the realm object
 * the string reads through, if any), and is otherwise absent. A key of another kind is `unsupported`.
 */
export function stringComputedRead(
  b: MemberAccessBuilders,
  instr: IrInstr,
  recv: IrValueId,
  key: IrValueId,
  prototype: string | undefined,
  unsupported: Arm,
  result: IrValueId,
): IrInstr[] {
  const byNumber = (r: IrValueId): IrInstr[] => {
    const [number, numeric] = [b.fresh(), b.fresh()];
    b.kinds.learn(numeric, ["number"]);
    const absent = (s: IrValueId): IrInstr[] => {
      if (prototype === undefined) return [b.intrinsic(instr, "js.value.undefined", [], s)];
      const [text, name, base] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        ...b.stringOf(instr, numeric, text),
        carried(text, name),
        ...b.realmIntrinsic(prototype, base),
        realmCall("js.object.get", [base, name, recv], s),
      ];
    };
    const index = (p: Positions, length: IrValueId) => {
      const at = p.integer(number);
      return { at, isIndex: p.isIndex(number, at, length) };
    };
    return [
      carried(key, numeric),
      b.intrinsic(instr, "js.number.unbox", [numeric], number),
      ...indexRead(b, instr, recv, index, absent, r),
    ];
  };
  const arm = (kind: string, r: IrValueId) => (kind === "number" ? byNumber(r) : unsupported(r));
  return b.kindChain(instr, key, result, arm, b.kindsOf(key), b.carrier);
}

/** The code unit of the string `recv` at the position `index` makes, where that is an index of it; else `absent`. */
function indexRead(
  b: MemberAccessBuilders,
  instr: IrInstr,
  recv: IrValueId,
  index: (p: Positions, length: IrValueId) => { readonly at: IrValueId; readonly isIndex: IrValueId },
  absent: Arm,
  result: IrValueId,
): IrInstr[] {
  const [text, ref] = [b.fresh(), b.fresh()];
  const p = positions(b.fresh);
  const length = p.length(text);
  const { at, isIndex } = index(p, length);
  const end = p.unitEnd(at, length);
  return [
    b.intrinsic(instr, "js.value.as_string", [recv], text),
    carried(text, ref),
    ...p.instrs,
    b.branch(isIndex, (r) => [realmCall(STRING_SUBSTRING, [ref, at, end], r)], absent, result, b.carrier),
  ];
}
