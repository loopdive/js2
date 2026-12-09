// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7931) String.prototype.replace with a search value that is not a RegExp (§22.1.3.19 steps 3–13): the first
 * occurrence of ToString(searchValue) in ToString(this) gives way to the replacement function's answer to
 * (matched, position, string), else to GetSubstitution of the template. A string search has no captures, so a template
 * without `$` is its own substitution; one with `$` (`$&`, `$$`, ...) is the run-time abort.
 */
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { argumentText, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Unsupported } from "./dynamic-regexp-test.js";
import { type Arm, I32 } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, carried } from "./dynamic-value-types.js";
import { positions } from "./string-positions.js";

/** The replacement of the match at the i32 `position`: its instructions and the native string they make. */
type Replacement = (position: IrValueId) => { readonly instrs: IrInstr[]; readonly text: IrValueId };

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
  const [text, needleText, subject, needle, zero] = Array.from({ length: 5 }, b.fresh);
  /** Whether `haystack` holds `pattern` (carriers) from 0, the i32 index into `index`. */
  const indexOf = (haystack: IrValueId, pattern: IrValueId, index: IrValueId, found: IrValueId): IrInstr[] => [
    realmCall("js.object.string-index-of", [haystack, pattern, zero], index),
    { kind: "binary", op: "i32.ge_s", lhs: index, rhs: zero, result: found, resultType: BOOLEAN },
  ];
  /** The string with its first occurrence of the needle replaced, else the string itself. */
  const splice =
    (replace: Replacement): Arm =>
    (r) => {
      const [position, found] = [b.fresh(), b.fresh()];
      const replaced: Arm = (s) => {
        const body: IrInstr[] = [];
        const p = positions(b.fresh, body);
        const [end, length] = [p.add(position, p.length(needleText)), p.length(text)];
        const [before, after, beforeText, afterText, head, joined] = Array.from({ length: 6 }, b.fresh);
        const inserted = replace(position);
        return [
          ...body,
          realmCall("js.object.string-substring", [subject, zero, position], before),
          realmCall("js.object.string-substring", [subject, end, length], after),
          ...inserted.instrs,
          b.intrinsic(instr, "js.value.as_string", [before], beforeText),
          b.intrinsic(instr, "js.value.as_string", [after], afterText),
          b.concat(beforeText, inserted.text, head),
          b.concat(head, afterText, joined),
          carried(joined, s),
        ];
      };
      return [...indexOf(subject, needle, position, found), b.branch(found, replaced, (s) => [carried(text, s)], r)];
    };
  const templated: Arm = (r) => {
    const [template, templateRef, dollar, dollarRef, at, special] = Array.from({ length: 6 }, b.fresh);
    return [
      ...argumentText(b, instr, replacement, template),
      carried(template, templateRef),
      b.text("$", dollar),
      carried(dollar, dollarRef),
      ...indexOf(templateRef, dollarRef, at, special),
      b.branch(
        special,
        unsupported("with a string search and a replacement template that holds '$'"),
        splice(() => ({ instrs: [], text: template })),
        r,
      ),
    ];
  };
  const functional: Arm = splice((position) => {
    const [number, boxed, self, answer, text] = Array.from({ length: 5 }, b.fresh);
    const invoke: IrInstr[] = b.program.objects.functions
      ? [
          { kind: "unary", op: "f64.convert_i32_s", rand: position, result: number, resultType: F64 },
          b.intrinsic(instr, "js.number.box", [number], boxed),
          b.intrinsic(instr, "js.value.undefined", [], self),
          {
            kind: "call",
            target: irClosureMethodReference(3),
            args: [self, replacement!, needle, boxed, subject],
            result: answer,
            resultType: CARRIER,
          },
        ]
      : b.abort(instr, "String.prototype.replace callback requires the realm's function dispatcher", answer);
    const instrs = [...invoke, ...b.stringOf(instr, answer, text)];
    return { instrs, text };
  });
  const callable = replacement === undefined ? undefined : b.holds(instr, replacement, ["function"]);
  return [
    ...argumentText(b, instr, receiver, text),
    carried(text, subject),
    ...argumentText(b, instr, search, needleText),
    carried(needleText, needle),
    { kind: "const", value: { kind: "i32", value: 0 }, result: zero, resultType: I32 },
    ...(callable === undefined || callable.known === false
      ? templated(result)
      : [...callable.instrs, b.branch(callable.cond, functional, templated, result, CARRIER)]),
  ];
}
