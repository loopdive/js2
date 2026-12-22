// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8363) The text of an array or object that JSON.stringify serializes (`dynamic-json-stringify.ts`): the brackets, the
 * members and the `,` between them, and (#8628) the line breaks and indent of a call with a space.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { INDEX, VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, F64, STRING, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { appendText, startText } from "./slot-instrs.js";
import { stringLength } from "./string-positions.js";

/** (#8628) What a call's replacer and space add to the state of the serializer. */
export interface Format {
  /** The object the value is a property of: ReplacerFunction's `this`. */
  readonly holder: IrValueId;
  /** ReplacerFunction, or `undefined`. */
  readonly replacer: IrValueId;
  /** PropertyList, a realm array of names, or `undefined`. */
  readonly names: IrValueId;
  /** The string each level adds to the indent. */
  readonly gap: IrValueId;
  /** The indent of the container the value stands in. */
  readonly indent: IrValueId;
}

/** A format as the last operands of the shared function `JSON_FORMAT_HELPER`, and back. */
type FormatOperands = readonly [IrValueId, IrValueId, IrValueId, IrValueId, IrValueId];
export const formatOperands = ({ holder, replacer, names, gap, indent }: Format): FormatOperands => [
  holder,
  replacer,
  names,
  gap,
  indent,
];
export function formatOf(operands: readonly IrValueId[]): Format {
  const [holder, replacer, names, gap, indent] = operands as FormatOperands;
  return { holder, replacer, names, gap, indent };
}

/** The state of the serializer (§25.5.2 step 11): the `stack` of open containers, and the format where the call has one. */
export interface State {
  readonly stack: IrValueId;
  readonly format?: Format;
}

/** (#8628) The line breaks of a container with a gap: what precedes each member and the closing bracket, and the colon. */
export interface Layout {
  readonly instrs: IrInstr[];
  readonly member: IrValueId;
  readonly close: IrValueId;
  readonly colon: IrValueId;
  /** The state its members serialize in. */
  readonly state: State;
}

/** The layout of the container `object`: without a gap no line breaks (steps 9 and 10 of SerializeJSONObject). */
export function layout(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  stack: IrValueId,
  format: Format,
): Layout {
  const { gap, indent } = format;
  const [gapText, indentText, innerText, length, zero, compact] = Array.from({ length: 6 }, b.fresh);
  const [inner, member, close, colon] = Array.from({ length: 4 }, b.fresh);
  /** `spaced` of a non-empty gap, else the constant `plain`. */
  const where = (plain: string, spaced: Arm, result: IrValueId) =>
    b.branch(compact, (r) => [b.text(plain, r)], spaced, result, STRING);
  const line =
    (text: IrValueId): Arm =>
    (r) => {
      const newline = b.fresh();
      return [b.text("\n", newline), b.concat(newline, text, r)];
    };
  return {
    member,
    close,
    colon,
    state: { stack, format: { ...format, holder: object, indent: inner } },
    instrs: [
      b.intrinsic(instr, "js.value.as_string", [gap], gapText),
      b.intrinsic(instr, "js.value.as_string", [indent], indentText),
      b.concat(indentText, gapText, innerText),
      carried(innerText, inner),
      stringLength(gapText, length),
      numberConst(0, zero),
      booleanOf("f64.eq", length, zero, compact),
      where("", line(innerText), member),
      where("", line(indentText), close),
      where(":", (r) => [b.text(": ", r)], colon),
    ],
  };
}

/** The text a container accumulates in a carrier slot, with the count of its members for the `,` between them. */
export function accumulator(b: ObjectStaticBuilders, instr: IrInstr, lines: Layout | undefined) {
  const output = b.slot("json output", VALUE);
  const members = b.slot("json members", INDEX);
  /** The string `text`, or the constant, appended. */
  const append = (text: IrValueId | string): IrInstr[] => {
    if (typeof text !== "string") return appendText(b, instr, output, text);
    const constant = b.fresh();
    return [b.text(text, constant), ...appendText(b, instr, output, constant)];
  };
  /** `then` where a member precedes. */
  const afterMember = (count: IrValueId, then: IrInstr[]): IrInstr[] => {
    const [zero, some] = [b.fresh(), b.fresh()];
    return [numberConst(0, zero), booleanOf("f64.lt", zero, count, some), statementIf(some, then)];
  };
  return {
    /** What separates a key from its value. */
    colon: lines?.colon ?? ":",
    append,
    /** The string the carrier `value` holds, appended. */
    piece: (value: IrValueId): IrInstr[] => {
      const text = b.fresh();
      return [b.intrinsic(instr, "js.value.as_string", [value], text), ...append(text)];
    },
    /** The text opened with `bracket`, no member yet. */
    open: (bracket: string): IrInstr[] => {
      const [text, zero] = [b.fresh(), b.fresh()];
      return [b.text(bracket, text), ...startText(b, output, text), numberConst(0, zero), writeSlot(members, zero)];
    },
    /** `pieces` as the next member: after a `,` past the first. */
    member: (pieces: IrInstr[]): IrInstr[] => {
      const [count, one, next] = Array.from({ length: 3 }, b.fresh);
      return [
        readSlot(members, count),
        ...afterMember(count, append(",")),
        ...(lines === undefined ? [] : append(lines.member)),
        ...pieces,
        numberConst(1, one),
        { kind: "binary", op: "f64.add", lhs: count, rhs: one, result: next, resultType: F64 },
        writeSlot(members, next),
      ];
    },
    /** The text closed with `bracket`. */
    close: (bracket: string): IrInstr[] => {
      if (lines === undefined) return append(bracket);
      const count = b.fresh();
      return [readSlot(members, count), ...afterMember(count, append(lines.close)), ...append(bracket)];
    },
    /** The accumulated text, into `result`. */
    read: (result: IrValueId): IrInstr => readSlot(output, result, CARRIER),
  };
}
export type Accumulator = ReturnType<typeof accumulator>;
