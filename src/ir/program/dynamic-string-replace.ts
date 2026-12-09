// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7931) String.prototype.replace with a search value that is not a RegExp (§22.1.3.19 steps 3–13): the first
 * occurrence of ToString(searchValue) in ToString(this) gives way to the replacement function's answer to
 * (matched, position, string), else to GetSubstitution of the template. A string search has no captures, so a template
 * without `$` is its own substitution; one with `$` (`$&`, `$$`, ...) is the run-time abort.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, realmCall } from "./dynamic-realm-calls.js";
import type { Unsupported } from "./dynamic-regexp-test.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import { argumentText, holdsLiteral } from "./string-operands.js";
import { positions } from "./string-positions.js";

/** The replacement of the match at the i32 `position`: a native string handed to `insert`, or an abort. */
type Replacement = (position: IrValueId, insert: (text: IrValueId) => Arm) => Arm;

export function stringReplace(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  unsupported: Unsupported,
  result: IrValueId,
): IrInstr[] {
  const {
    instr,
    receiver,
    args: [search, replacement],
  } = call;
  const [text, needleText, subject, needle] = Array.from({ length: 4 }, b.fresh);
  /** The string with its first occurrence of the needle replaced, else the string itself. */
  const splice =
    (replace: Replacement): Arm =>
    (r) => {
      const body: IrInstr[] = [];
      const p = positions(b.fresh, body);
      const zero = p.constant(0);
      const position = b.fresh();
      body.push(realmCall("js.object.string-index-of", [subject, needle, zero], position));
      const found = p.below(p.constant(-1), position);
      const insert =
        (inserted: IrValueId): Arm =>
        (s) => {
          const halves: IrInstr[] = [];
          const q = positions(b.fresh, halves);
          const [end, length] = [q.add(position, q.length(needleText)), q.length(text)];
          const [before, after, beforeText, afterText, head, joined] = Array.from({ length: 6 }, b.fresh);
          return [
            ...halves,
            realmCall("js.object.string-substring", [subject, zero, position], before),
            realmCall("js.object.string-substring", [subject, end, length], after),
            b.intrinsic(instr, "js.value.as_string", [before], beforeText),
            b.intrinsic(instr, "js.value.as_string", [after], afterText),
            b.concat(beforeText, inserted, head),
            b.concat(head, afterText, joined),
            carried(joined, s),
          ];
        };
      return [...body, b.branch(found, replace(position, insert), (s) => [carried(text, s)], r, CARRIER)];
    };
  const templated: Arm = (r) => {
    const [template, templateRef] = [b.fresh(), b.fresh()];
    const body: IrInstr[] = [...argumentText(b, instr, replacement, template), carried(template, templateRef)];
    const special = holdsLiteral(b, body, templateRef, "$");
    const substitute: Replacement = (_, insert) => (s) => [
      b.branch(
        special,
        unsupported("with a string search and a replacement template that holds '$'"),
        insert(template),
        s,
        CARRIER,
      ),
    ];
    return [...body, ...splice(substitute)(r)];
  };
  const functional = (callback: IrValueId): Arm =>
    splice((position, insert) => (s) => {
      const body: IrInstr[] = [];
      const number = positions(b.fresh, body).asNumber(position);
      const [boxed, self, answer, answerText] = Array.from({ length: 4 }, b.fresh);
      return [
        ...body,
        b.intrinsic(instr, "js.number.box", [number], boxed),
        b.intrinsic(instr, "js.value.undefined", [], self),
        ...callbackCall(b, instr, "String.prototype.replace", callback, self, [needle, boxed, subject], answer),
        ...b.stringOf(instr, answer, answerText),
        ...insert(answerText)(s),
      ];
    });
  const conversions = [
    ...argumentText(b, instr, receiver, text),
    carried(text, subject),
    ...argumentText(b, instr, search, needleText),
    carried(needleText, needle),
  ];
  if (replacement === undefined) return [...conversions, ...templated(result)];
  const callable = b.holds(instr, replacement, ["function"]);
  return [
    ...conversions,
    ...(callable.known === false
      ? templated(result)
      : [...callable.instrs, b.branch(callable.cond, functional(replacement), templated, result, CARRIER)]),
  ];
}
