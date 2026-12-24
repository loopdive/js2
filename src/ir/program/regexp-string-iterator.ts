// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8411) RegExp String iterators (§22.2.9): CreateRegExpStringIterator and %RegExpStringIteratorPrototype%.next. The
 * iterated object is a private Array of [[IteratingRegExp]], [[IteratedString]] and the flags string, which holds
 * [[Global]] and [[Unicode]]; an exhausted iterator is [[Done]].
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { InPlaceCall } from "./builtin-method-algorithms.js";
import { emptyArray } from "./dynamic-array-like.js";
import { createIndex, getIndex } from "./dynamic-index-operations.js";
import { iterResult } from "./dynamic-generators.js";
import { createIteratorObject, exhaust, exhausted, iteratorNext } from "./dynamic-iterator-objects.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { regexpExecution } from "./dynamic-regexp-test.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, booleanConst, numberConst, statementIf } from "./dynamic-value-types.js";
import { fullUnicode, takeMatch } from "./regexp-global-match.js";
import { holdsLiteral } from "./string-operands.js";

/** CreateRegExpStringIterator over `regexp`, the string `subject` and the string `flags`, into `result`. */
export function createRegExpStringIterator(
  b: ObjectStaticBuilders,
  regexp: IrValueId,
  subject: IrValueId,
  flags: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const slots = b.fresh();
  const fill = [regexp, subject, flags].flatMap((value, position) => {
    const index = b.fresh();
    return [numberConst(position, index), createIndex(slots, index, value)];
  });
  return [...emptyArray(b, slots), ...fill, ...createIteratorObject(b, "RegExpString", slots, "values", result)];
}

/**
 * %RegExpStringIteratorPrototype%.next (§22.2.9.2.1) called on the receiver of `call`, into `result`: one RegExpExec a
 * step. No match exhausts the iterator, as does the only step of a RegExp that is not global; an `exec` that throws
 * does not.
 */
export function regexpStringIteratorNext(b: ObjectStaticBuilders, call: InPlaceCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const step =
    (slots: IrValueId): Arm =>
    (r) => {
      const [regexp, subject, flags, match, missing, start, done] = Array.from({ length: 7 }, b.fresh);
      const read = [regexp, subject, flags].flatMap((value, position) => {
        const index = b.fresh();
        return [numberConst(position, index), ...getIndex(b, slots, index, value)];
      });
      const found: Arm = (s) => {
        const body: IrInstr[] = [];
        const global = holdsLiteral(b, body, flags, "g");
        const unicode = fullUnicode(b, body, flags);
        return [
          ...body,
          statementIf(
            global,
            takeMatch(b, instr, regexp, subject, unicode, match, () => []),
            exhaust(b, receiver, start),
          ),
          booleanConst(false, done),
          ...iterResult(b, instr, match, done, s),
        ];
      };
      return [
        ...read,
        ...regexpExecution(b, instr, regexp, subject)(match),
        numberConst(0, start),
        ...b.anyKind(instr, ["null"], match, missing),
        b.branch(missing, (s) => [...exhaust(b, receiver, start), ...exhausted(b, instr, s)], found, r, CARRIER),
      ];
    };
  return iteratorNext(b, "RegExpString", call, step, result);
}
