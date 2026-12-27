// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** String.prototype.localeCompare (§22.1.3.12) in the order of the Unicode root collation, which `en` engines use. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { indexSearch } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import { NORMALIZATION_FORMS } from "./dynamic-string-normalize.js";
import { argumentText, codeUnitAt, whereAbsent } from "./string-operands.js";
import { positions, stringLength } from "./string-positions.js";

/**
 * The ASCII characters that the collation does not ignore, in its order, so a character's weight is its place. The first
 * place is the end of a string, which sorts before every character.
 */
const ORDER =
  "\0\t\n\v\f\r _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789aAbBcCdDeEfFgGhHiIjJkKlLmMnNoOpPqQrRsStTuUvVwWxXyYzZ";
/** The unified ideographs follow every alphabet; two of them have an order that is no code unit's. */
const IDEOGRAPHS = { first: 0x4e00, count: 0x9fa6 - 0x4e00 };

const NFC = NORMALIZATION_FORMS.indexOf("NFC");

/** A string by its text and its carrier. */
interface Compared {
  readonly text: IrValueId;
  readonly carrier: IrValueId;
}

/**
 * ToString of both, then where their lower cases first differ the order there, else where they themselves do. A
 * character without a weight here, two ideographs or an argument that chooses a locale is a run-time abort.
 * (#9757) Canonically equivalent strings compare as 0 (§22.1.3.12): a program that `spellsDecomposed` composes both first.
 */
export function localeCompare(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const [own, that, ownCarrier, thatCarrier] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  /** The string that `convert` makes of `carrier`. */
  const converted = (carrier: IrValueId, convert: (from: IrValueId, to: IrValueId) => IrInstr[]) => {
    const [text, made] = [b.fresh(), b.fresh()];
    const instrs = [...convert(carrier, made), b.intrinsic(instr, "js.value.as_string", [made], text)];
    return { instrs, text, carrier: made };
  };
  const composed = (text: IrValueId, carrier: IrValueId) =>
    b.program.objects.spellsDecomposed
      ? converted(carrier, (from, to) => b.selectorCall("js.object.string-normalize", [from], NFC, to))
      : { instrs: [], text, carrier };
  const [left, right] = [composed(own, ownCarrier), composed(that, thatCarrier)];
  const byCase = orderWhereTheyDiffer(b, instr, left, right, numberAnswer(b, instr, 0));
  const byLetter: Arm = (r) => {
    const lower = ({ carrier }: Compared) =>
      converted(carrier, (from, to) => [realmCall("js.object.string-to-lower", [from], to)]);
    const [a, c] = [lower(left), lower(right)];
    return [...a.instrs, ...c.instrs, ...orderWhereTheyDiffer(b, instr, a, c, byCase)(r)];
  };
  const inDefaultLocale = args
    .slice(1, 3)
    .reduceRight<Arm>(
      (then, option) => whereAbsent(b, instr, option, then, "localeCompare with a locale or options"),
      byLetter,
    );
  return [
    ...b.stringOf(instr, receiver, own),
    ...argumentText(b, instr, args[0], that),
    carried(own, ownCarrier),
    carried(that, thatCarrier),
    ...left.instrs,
    ...right.instrs,
    ...inDefaultLocale(result),
  ];
}

const numberAnswer =
  (b: ObjectStaticBuilders, instr: IrInstr, value: number): Arm =>
  (r) => {
    const answer = b.fresh();
    return [numberConst(value, answer), b.intrinsic(instr, "js.number.box", [answer], r)];
  };

/** `equal` where `left` and `right` have the same code units, else -1 or 1 by the weights of the first that differ. */
function orderWhereTheyDiffer(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  left: Compared,
  right: Compared,
  equal: Arm,
): Arm {
  return (r) => {
    const body: IrInstr[] = [];
    const [start, end, found] = [b.fresh(), b.fresh(), b.fresh()];
    const differs = (index: IrValueId, answer: IrValueId): IrInstr[] => {
      const read: IrInstr[] = [];
      const at = positions(b.fresh, read).integer(index);
      const [a, c] = [codeUnitAt(b, read, left.text, at), codeUnitAt(b, read, right.text, at)];
      return [...read, { kind: "binary", op: "i32.ne", lhs: a, rhs: c, result: answer, resultType: BOOLEAN }];
    };
    body.push(numberConst(0, start), stringLength(left.text, end));
    body.push(...indexSearch(b, "compared character", start, end, differs, found));
    const p = positions(b.fresh, body);
    const at = p.integer(found);
    const [a, c] = [weightAt(b, body, left, at), weightAt(b, body, right, at)];
    const [known, before, after] = [p.below(p.constant(-1), p.min(a, c)), p.below(a, c), p.below(c, a)];
    const ended = p.below(a, p.constant(1));
    const unknown: Arm = (s) => b.abort(instr, "localeCompare of characters without an order", s);
    const sameWeight: Arm = (s) => [b.branch(ended, equal, unknown, s, CARRIER)];
    const notBefore: Arm = (s) => [b.branch(after, numberAnswer(b, instr, 1), sameWeight, s, CARRIER)];
    const ordered: Arm = (s) => [b.branch(before, numberAnswer(b, instr, -1), notBefore, s, CARRIER)];
    return [...body, b.branch(known, ordered, unknown, r, CARRIER)];
  };
}

/** The weight of the character of `compared` at `at`, 0 at the end, -1 where it has none here. */
function weightAt(b: ObjectStaticBuilders, body: IrInstr[], compared: Compared, at: IrValueId): IrValueId {
  const p = positions(b.fresh, body);
  const [order, orderCarrier, character, place] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  const length = p.length(compared.text);
  body.push(
    b.text(ORDER, order),
    carried(order, orderCarrier),
    realmCall("js.object.string-substring", [compared.carrier, at, p.unitEnd(at, length)], character),
    realmCall("js.object.string-index-of", [orderCarrier, character, p.constant(1)], place),
  );
  const ideograph = p.inRange(codeUnitAt(b, body, compared.text, at), IDEOGRAPHS.first, IDEOGRAPHS.count);
  const weight = p.select(ideograph, p.constant(ORDER.length), place);
  return p.select(p.below(at, length), weight, p.constant(0));
}
