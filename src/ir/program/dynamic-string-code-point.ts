// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import { codePointValue, substringText } from "./string-operands.js";
import { positions, type Positions } from "./string-positions.js";

/** What a method reads of the string carrier `text` at the i32 `at`, an index of it. */
type ReadAt = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  text: IrValueId,
  at: IrValueId,
) => (result: IrValueId) => IrInstr[];

/**
 * ToString of the receiver, then ToIntegerOrInfinity of the first argument, which `index` maps to a position;
 * `undefined` where that is no index of the string, else what `read` answers there.
 */
const atPosition =
  (index: (p: Positions, at: IrValueId, length: () => IrValueId) => IrValueId, read: ReadAt) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const { instr, receiver, args } = call;
    const [text, subject, number] = [b.fresh(), b.fresh(), b.fresh()];
    const body: IrInstr[] = [
      ...b.stringOf(instr, receiver, text),
      carried(text, subject),
      ...(args[0] === undefined ? [numberConst(0, number)] : b.toNumber(instr, args[0], number)),
    ];
    const p = positions(b.fresh, body);
    const at = index(p, p.integer(number), () => p.length(text));
    const isIndex = p.both(p.below(p.constant(-1), at), p.below(at, p.length(text)));
    return [
      ...body,
      b.branch(
        isIndex,
        read(b, instr, subject, at),
        (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
        result,
        CARRIER,
      ),
    ];
  };

/** (#8859) §22.1.3.4: the code point at the position (a lone surrogate is its own). */
export const codePointAt = atPosition(
  (_p, at) => at,
  (b, instr, text, at) => (r) => {
    const read: IrInstr[] = [];
    const value = positions(b.fresh, read).asNumber(codePointValue(b, read, text, at));
    return [...read, b.intrinsic(instr, "js.number.box", [value], r)];
  },
);

/** (#8903) §22.1.3.1: the code unit at the position, a negative one from the string's end. */
export const stringAt = atPosition(
  (p, at, length) => p.select(p.below(at, p.constant(0)), p.add(length(), at), at),
  (b, instr, text, at) => (r) => {
    const read: IrInstr[] = [];
    const p = positions(b.fresh, read);
    const [unit, end] = [b.fresh(), p.add(at, p.constant(1))];
    return [...read, ...substringText(b, instr, text, at, end, unit), carried(unit, r)];
  },
);
