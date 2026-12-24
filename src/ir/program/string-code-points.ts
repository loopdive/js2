// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8129, #8903) The code point at a position of a string, as its width and its value, and the two String.prototype
 * methods that read one position and answer `undefined` outside the string: `at` (§22.1.3.1) and `codePointAt`
 * (§22.1.3.4).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import { codeUnitAt } from "./string-operands.js";
import { positions, type Positions } from "./string-positions.js";

/** The first code unit of each surrogate half, how many each half spans, and the first code point of a pair. */
const [LEADING, TRAILING, SURROGATES, FIRST_ASTRAL] = [0xd800, 0xdc00, 0x400, 0x10000];

/** Append the reads of the code unit of `text` at `at` and the next one: each, and whether it is its half of a pair. */
function surrogatesAt(
  b: Pick<ObjectStaticBuilders, "fresh">,
  body: IrInstr[],
  p: Positions,
  text: IrValueId,
  at: IrValueId,
  one: IrValueId,
) {
  const unit = codeUnitAt(b, body, text, at);
  const leading = p.inRange(unit, LEADING, SURROGATES);
  const next = codeUnitAt(b, body, text, p.add(at, one));
  return { unit, leading, next, trailing: p.inRange(next, TRAILING, SURROGATES) };
}

/**
 * Append CodePointAt (§11.1.4) of the string carrier `text` at the i32 `at` to `body`, as the i32 number of code units
 * it spans: two for a leading surrogate followed by a trailing one, else one.
 */
export function codePointWidth(
  b: Pick<ObjectStaticBuilders, "fresh">,
  body: IrInstr[],
  text: IrValueId,
  at: IrValueId,
): IrValueId {
  const p = positions(b.fresh, body);
  const [one, two] = [p.constant(1), p.constant(2)];
  const { leading, trailing } = surrogatesAt(b, body, p, text, at, one);
  return p.select(leading, p.select(trailing, two, one), one);
}

/** What a method reads at a position inside the string carrier `text`, appended to `body`: the answer's carrier. */
type ReadAt = (
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  body: IrInstr[],
  text: IrValueId,
  at: IrValueId,
) => IrValueId;

/** `at`'s string of one code unit. */
const unitText: ReadAt = (b, _call, body, text, at) => {
  const p = positions(b.fresh, body);
  const unit = b.fresh();
  body.push(realmCall("js.object.string-substring", [text, at, p.add(at, p.constant(1))], unit));
  return unit;
};

/** `codePointAt`'s Number: a pair's code point, else the code unit. */
const codePoint: ReadAt = (b, call, body, text, at) => {
  const p = positions(b.fresh, body);
  const { unit, leading, next, trailing } = surrogatesAt(b, body, p, text, at, p.constant(1));
  const high = p.times(p.sub(unit, p.constant(LEADING)), p.constant(SURROGATES));
  const pair = p.add(p.add(high, p.sub(next, p.constant(TRAILING))), p.constant(FIRST_ASTRAL));
  const boxed = b.fresh();
  const value = p.asNumber(p.select(p.both(leading, trailing), pair, unit));
  body.push(b.intrinsic(call.instr, "js.number.box", [value], boxed));
  return boxed;
};

/**
 * The receiver's ToString, ToIntegerOrInfinity of the first argument (`fromEnd`: a negative one counts from the
 * string's end), then `read` there, or `undefined` outside the string.
 */
const atPosition =
  (read: ReadAt, fromEnd: boolean) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const { instr, receiver, args } = call;
    const [native, text, number] = [b.fresh(), b.fresh(), b.fresh()];
    const body: IrInstr[] = [
      ...b.stringOf(instr, receiver, native),
      carried(native, text),
      ...(args[0] === undefined ? [numberConst(0, number)] : b.toNumber(instr, args[0], number)),
    ];
    const p = positions(b.fresh, body);
    const [position, length] = [p.integer(number), p.length(native)];
    const at = fromEnd ? p.select(p.below(position, p.constant(0)), p.add(length, position), position) : position;
    body.push(
      b.branch(
        p.within(at, length),
        (r) => {
          const inside: IrInstr[] = [];
          inside.push(carried(read(b, call, inside, text, at), r));
          return inside;
        },
        (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
        result,
        CARRIER,
      ),
    );
    return body;
  };
export const stringAt = atPosition(unitText, true);
export const stringCodePointAt = atPosition(codePoint, false);
