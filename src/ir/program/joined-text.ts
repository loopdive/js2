// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9039) The steps that Array.prototype.join, its variants and Iterator.prototype.join share. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { closingOnThrow } from "./dynamic-iterator-protocol.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, statementIf } from "./dynamic-value-types.js";
import { appendText } from "./slot-instrs.js";

/** The separator of a join as a String into `result`: "," where it is missing or `undefined`. */
export function separatorText(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  separator: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const absent = (r: IrValueId) => [b.text(",", r)];
  if (separator === undefined) return absent(result);
  const missing = b.holds(instr, separator, ["undefined"]);
  return [...missing.instrs, b.branch(missing.cond, absent, (r) => b.stringOf(instr, separator, r), result)];
}

/** Where a join has come to: the slot it accumulates in, the separator's text, the element's index and the constant 0. */
export interface JoinStep {
  readonly output: number;
  readonly separator: IrValueId;
  readonly index: IrValueId;
  readonly zero: IrValueId;
}

/** One element of a join, which `read` defines: the separator before every one but the first, then its text, if any. */
export function joinElement(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  { output, separator, index, zero }: JoinStep,
  element: IrValueId,
  read: IrInstr[],
  convert = (value: IrValueId, text: IrValueId) => b.stringOf(instr, value, text),
): IrInstr[] {
  const [nonfirst, text] = [b.fresh(), b.fresh()];
  const absent = b.holds(instr, element, ["undefined", "null"]);
  return [
    { kind: "binary", op: "f64.gt", lhs: index, rhs: zero, result: nonfirst, resultType: BOOLEAN },
    statementIf(nonfirst, appendText(b, instr, output, separator)),
    ...read,
    ...absent.instrs,
    statementIf(absent.cond, [], [...convert(element, text), ...appendText(b, instr, output, text)]),
  ];
}

/**
 * (#9141) `elements`, the visit of the elements of `object`, unless a join of it is already running: an array that
 * contains itself adds nothing where it stands (`join-stack-bodies.ts`). The elements come after the length and the
 * separator, whose conversions may join `object` themselves.
 */
export function unlessJoining(b: ObjectStaticBuilders, object: IrValueId, elements: IrInstr[]): IrInstr[] {
  const starts = b.fresh();
  const leave = () => realmCall("js.object.join-leave", []);
  return [
    realmCall("js.object.join-enter", [object], starts),
    statementIf(starts, [closingOnThrow(b, "join", [leave()], elements), leave()]),
  ];
}
