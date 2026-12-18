// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8129) String iterators (§22.1.5) in the dynamic-value legalization: String.prototype[@@iterator] creates one over
 * ToString of its `this` ({@link stringIteratorMethod}), and %StringIteratorPrototype%.next steps it
 * (`dynamic-iterator-objects.ts`) by code points (§11.1.4 CodePointAt): a leading surrogate followed by a trailing one
 * is one value of two code units, any other code unit, a lone surrogate too, a value of its own.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall, InPlaceCall } from "./builtin-method-algorithms.js";
import { createIteratorObject, iteratorObjectNext, type IterationSource } from "./dynamic-iterator-objects.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { carried } from "./dynamic-value-types.js";
import { requireObjectCoercible } from "./string-method-algorithms.js";
import { positions } from "./string-positions.js";

/** The first code unit of each surrogate half, and how many each half spans. */
const [LEADING, TRAILING, SURROGATES] = [0xd800, 0xdc00, 0x400];

/** A String iterator's values: the code point at the index while it is below the string's length. */
const STRING_SOURCE: IterationSource = {
  family: "String",
  seek: (b, instr, string, index) => {
    const text = b.fresh();
    const instrs: IrInstr[] = [b.intrinsic(instr, "js.value.as_string", [string], text)];
    const p = positions(b.fresh, instrs);
    const at = p.integer(index);
    // Past the end the code unit is NaN, whose integer is no surrogate.
    const unitAt = (position: IrValueId): IrValueId => {
      const unit = b.fresh();
      instrs.push(realmCall("js.object.string-char-code-at", [string, position], unit));
      return p.integer(unit);
    };
    const [one, two] = [p.constant(1), p.constant(2)];
    const leading = p.inRange(unitAt(at), LEADING, SURROGATES);
    const trailing = p.inRange(unitAt(p.add(at, one)), TRAILING, SURROGATES);
    const width = p.select(leading, p.select(trailing, two, one), one);
    return { instrs, position: index, found: p.below(at, p.length(text)), end: p.asNumber(p.add(at, width)) };
  },
  value: (b, _instr, string, position, end) => (r) => {
    const instrs: IrInstr[] = [];
    const p = positions(b.fresh, instrs);
    instrs.push(realmCall("js.object.string-substring", [string, p.integer(position), p.integer(end)], r));
    return instrs;
  },
};

/** %StringIteratorPrototype%.next (§22.1.5.1.1) called on the receiver of `call`, into `result`. */
export const stringIteratorNext = (b: ObjectStaticBuilders, call: InPlaceCall, result: IrValueId): IrInstr[] =>
  iteratorObjectNext(b, STRING_SOURCE, call, result);

/** String.prototype[@@iterator] (§22.1.3.36): RequireObjectCoercible, then CreateStringIterator of ToString(this). */
export const stringIteratorMethod = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] =>
  requireObjectCoercible(
    b,
    call,
    "String.prototype[Symbol.iterator]",
    (r) => createStringIterator(b, call.instr, call.receiver, r),
    result,
  );

/** CreateStringIterator (§22.1.5.1) over ToString(`value`) into `result`. */
export function createStringIterator(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [text, string] = [b.fresh(), b.fresh()];
  return [
    ...b.stringOf(instr, value, text),
    carried(text, string),
    ...createIteratorObject(b, "String", string, "values", result),
  ];
}
